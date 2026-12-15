/**
 * Ketonet AI — Deterministic Chef-Anchored L1-MILP Solver & Layer 3 Faithfulness Verifier
 * Primary solver: HiGHS C++ compiled to WebAssembly (highs-js via CDN).
 * Automatic fallback: Built-in Pure-JS Two-Phase Revised Simplex with discrete integer enumeration for eggs.
 */

const HIGHS_CDN_BASE = "https://cdn.jsdelivr.net/npm/highs@1.8.0/build";
let highsInstancePromise = null;
let solverBackendName = "HiGHS WASM";

async function loadHighsWasm() {
  if (highsInstancePromise) return highsInstancePromise;
  highsInstancePromise = new Promise((resolve) => {
    if (typeof window === "undefined") return resolve(null);
    const initHighs = () => {
      if (typeof window.Module !== "function") return resolve(null);
      window.Module({ locateFile: (f) => `${HIGHS_CDN_BASE}/${f}` })
        .then((inst) => {
          solverBackendName = "HiGHS WASM";
          resolve(inst);
        })
        .catch(() => {
          solverBackendName = "JS Simplex MILP";
          resolve(null);
        });
    };
    if (typeof window.Module === "function") return initHighs();
    const s = document.createElement("script");
    s.src = `${HIGHS_CDN_BASE}/highs.js`;
    s.async = true;
    s.onload = initHighs;
    s.onerror = () => {
      solverBackendName = "JS Simplex MILP";
      resolve(null);
    };
    document.head.appendChild(s);
  });
  return highsInstancePromise;
}

export function getSolverBackend() {
  return solverBackendName;
}

function fmtTerm(coef, name) {
  if (Math.abs(coef) < 1e-12) return "";
  const sign = coef >= 0 ? " + " : " - ";
  return `${sign}${Math.abs(coef).toFixed(8)} ${name}`;
}

function buildCplexLp(items, target, unitG, integrality, bounds) {
  const n = items.length;
  const tk = Number(target.kcal);
  const tr = Number(target.ratio);
  const mp = Number(target.proteine);
  const mc = Number(target.carboidrati);

  let obj = "Minimize\n obj:";
  for (let i = 0; i < n; i++) {
    obj += ` + 0.15 dp${i} + 0.15 dn${i}`;
  }
  obj += " + 250 sp + 45 sn\n";

  const st = ["Subject To"];
  // Energy balance
  let rk = " kcal:";
  for (let i = 0; i < n; i++) rk += fmtTerm((items[i].kcal_100g / 100.0) * unitG[i], `x${i}`);
  rk += ` - 1 sp + 1 sn = ${tk.toFixed(6)}`;
  st.push(rk);

  // Chef-anchored L1 deviation
  for (let i = 0; i < n; i++) {
    const ideal = Number(items[i].ideal_g || 30.0);
    st.push(` anc${i}: ${unitG[i].toFixed(6)} x${i} - 1 dp${i} + 1 dn${i} = ${ideal.toFixed(6)}`);
  }

  // Ketogenic Ratio bounds (tr - 0.02 <= L/(P+C) <= tr + 0.02)
  let rhi = " rhi:", rlo = " rlo:";
  for (let i = 0; i < n; i++) {
    const lu = (items[i].lipidi_100g / 100.0) * unitG[i];
    const pcu = ((items[i].proteine_100g + items[i].carboidrati_100g) / 100.0) * unitG[i];
    rhi += fmtTerm(lu - (tr + 0.02) * pcu, `x${i}`);
    rlo += fmtTerm(-lu + (tr - 0.02) * pcu, `x${i}`);
  }
  st.push(`${rhi} <= 0`);
  st.push(`${rlo} <= 0`);

  // Hard Protein Wall (Anti-Neoglucogenesis)
  let rp = " prot:";
  for (let i = 0; i < n; i++) rp += fmtTerm((items[i].proteine_100g / 100.0) * unitG[i], `x${i}`);
  st.push(`${rp} <= ${mp.toFixed(6)}`);

  // Carb Cap
  let rc = " carb:";
  for (let i = 0; i < n; i++) rc += fmtTerm((items[i].carboidrati_100g / 100.0) * unitG[i], `x${i}`);
  st.push(`${rc} <= ${(mc + 0.25).toFixed(6)}`);

  // Bounds
  const bnd = ["Bounds"];
  for (let i = 0; i < n; i++) {
    bnd.push(` ${bounds[i][0].toFixed(6)} <= x${i} <= ${bounds[i][1].toFixed(6)}`);
    bnd.push(` dp${i} >= 0`);
    bnd.push(` dn${i} >= 0`);
  }
  bnd.push(` 0 <= sp <= 6`);
  bnd.push(` 0 <= sn <= ${(tk * 0.38).toFixed(6)}`);

  const generals = [];
  for (let i = 0; i < n; i++) if (integrality[i] === 1) generals.push(`x${i}`);
  let lp = `${obj}${st.join("\n")}\n${bnd.join("\n")}\n`;
  if (generals.length) lp += `General\n ${generals.join(" ")}\n`;
  lp += "End\n";
  return lp;
}

/**
 * Pure-JS Two-Phase Simplex Solver (min c^T x s.t. Ax <= b, Ex = d, lb <= x <= ub)
 * Used seamlessly as fallback if HiGHS WASM CDN is unreachable.
 */
function solveLpPureJs(cOrig, A_ub, b_ub, A_eq, b_eq, bounds) {
  const n = cOrig.length;
  // Shift variables: y_j = x_j - lb_j >= 0, y_j <= ub_j - lb_j
  const lb = bounds.map(b => b[0]);
  const ub = bounds.map(b => b[1]);

  const rows = []; // { a: Float64Array(n), rhs: number, type: '<=' | '=' }
  for (let i = 0; i < A_ub.length; i++) {
    let rhs = b_ub[i];
    const a = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      a[j] = A_ub[i][j];
      rhs -= a[j] * lb[j];
    }
    rows.push({ a, rhs, type: "<=" });
  }
  for (let i = 0; i < A_eq.length; i++) {
    let rhs = b_eq[i];
    const a = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      a[j] = A_eq[i][j];
      rhs -= a[j] * lb[j];
    }
    rows.push({ a, rhs, type: "=" });
  }
  for (let j = 0; j < n; j++) {
    if (ub[j] !== null && isFinite(ub[j])) {
      const a = new Float64Array(n);
      a[j] = 1.0;
      rows.push({ a, rhs: ub[j] - lb[j], type: "<=" });
    }
  }

  // Flip negative RHS rows
  for (const r of rows) {
    if (r.rhs < -1e-12) {
      r.rhs = -r.rhs;
      for (let j = 0; j < n; j++) r.a[j] = -r.a[j];
      if (r.type === "<=") r.type = ">=";
    } else if (r.rhs < 0) {
      r.rhs = 0;
    }
  }

  const m = rows.length;
  let numSlack = 0, numArt = 0;
  for (const r of rows) {
    if (r.type === "<=") numSlack++;
    else if (r.type === ">=") { numSlack++; numArt++; }
    else numArt++;
  }
  const totalVars = n + numSlack + numArt;
  const cols = totalVars + 1;
  const tab = Array.from({ length: m + 1 }, () => new Float64Array(cols));
  const basis = new Int32Array(m);
  const artCols = [];

  let sIdx = n, aIdx = n + numSlack;
  for (let i = 0; i < m; i++) {
    const r = rows[i];
    for (let j = 0; j < n; j++) tab[i][j] = r.a[j];
    tab[i][totalVars] = r.rhs;
    if (r.type === "<=") {
      tab[i][sIdx] = 1.0;
      basis[i] = sIdx++;
    } else if (r.type === ">=") {
      tab[i][sIdx++] = -1.0;
      tab[i][aIdx] = 1.0;
      basis[i] = aIdx;
      artCols.push(aIdx++);
    } else {
      tab[i][aIdx] = 1.0;
      basis[i] = aIdx;
      artCols.push(aIdx++);
    }
  }

  const pivot = (pr, pc) => {
    const pv = tab[pr][pc];
    const rowPr = tab[pr];
    for (let j = 0; j < cols; j++) rowPr[j] /= pv;
    for (let i = 0; i <= m; i++) {
      if (i === pr) continue;
      const factor = tab[i][pc];
      if (Math.abs(factor) < 1e-15) continue;
      const rowI = tab[i];
      for (let j = 0; j < cols; j++) rowI[j] -= factor * rowPr[j];
    }
    basis[pr] = pc;
  };

  const runSimplex = (maxCol, maxIter = 800) => {
    const EPS = 1e-9;
    for (let it = 0; it < maxIter; it++) {
      // Bland's rule / steepest descent hybrid
      let pc = -1, bestVal = -EPS;
      for (let j = 0; j < maxCol; j++) {
        if (tab[m][j] < bestVal) {
          bestVal = tab[m][j];
          pc = j;
        }
      }
      if (pc === -1) return true;
      let pr = -1, minRatio = Infinity;
      for (let i = 0; i < m; i++) {
        const aij = tab[i][pc];
        if (aij > EPS) {
          const ratio = tab[i][totalVars] / aij;
          if (ratio < minRatio - 1e-12 || (Math.abs(ratio - minRatio) <= 1e-12 && basis[i] < (pr >= 0 ? basis[pr] : 1e9))) {
            minRatio = ratio;
            pr = i;
          }
        }
      }
      if (pr === -1) return false; // unbounded
      pivot(pr, pc);
    }
    return true;
  };

  // Phase 1: minimize sum of artificial variables
  if (artCols.length > 0) {
    for (const ac of artCols) tab[m][ac] = 1.0;
    for (let i = 0; i < m; i++) {
      if (basis[i] >= n + numSlack) {
        for (let j = 0; j < cols; j++) tab[m][j] -= tab[i][j];
      }
    }
    if (!runSimplex(totalVars, 1200)) return { ok: false };
    if (-tab[m][totalVars] > 1e-5) return { ok: false };
    // Drive out remaining artificials in basis at 0
    for (let i = 0; i < m; i++) {
      if (basis[i] >= n + numSlack) {
        for (let j = 0; j < n + numSlack; j++) {
          if (Math.abs(tab[i][j]) > 1e-8) {
            pivot(i, j);
            break;
          }
        }
      }
    }
  }

  // Phase 2: original objective
  tab[m].fill(0);
  for (let j = 0; j < n; j++) tab[m][j] = cOrig[j];
  for (let i = 0; i < m; i++) {
    const bCol = basis[i];
    const cb = bCol < n ? cOrig[bCol] : 0.0;
    if (Math.abs(cb) > 1e-15) {
      for (let j = 0; j < cols; j++) tab[m][j] -= cb * tab[i][j];
    }
  }
  if (!runSimplex(n + numSlack, 1200)) return { ok: false };

  const x = new Float64Array(n);
  for (let j = 0; j < n; j++) x[j] = lb[j];
  for (let i = 0; i < m; i++) {
    if (basis[i] < n) x[basis[i]] = lb[basis[i]] + Math.max(0, tab[i][totalVars]);
  }
  let objVal = 0;
  for (let j = 0; j < n; j++) objVal += cOrig[j] * x[j];
  return { ok: true, x, objVal };
}

function solveWithFallback(items, target, unitG, integrality, bounds) {
  const n = items.length;
  const tk = Number(target.kcal), tr = Number(target.ratio), mp = Number(target.proteine), mc = Number(target.carboidrati);
  const nv = 3 * n + 2, sp = 3 * n, sn = 3 * n + 1;

  const c = new Float64Array(nv);
  for (let i = 0; i < n; i++) { c[n + i] = 0.15; c[2 * n + i] = 0.15; }
  c[sp] = 250.0; c[sn] = 45.0;

  const A_eq = [], b_eq = [];
  const rk = new Float64Array(nv);
  for (let i = 0; i < n; i++) rk[i] = (items[i].kcal_100g / 100.0) * unitG[i];
  rk[sp] = -1.0; rk[sn] = 1.0;
  A_eq.push(rk); b_eq.push(tk);

  for (let i = 0; i < n; i++) {
    const ra = new Float64Array(nv);
    ra[i] = unitG[i]; ra[n + i] = -1.0; ra[2 * n + i] = 1.0;
    A_eq.push(ra); b_eq.push(Number(items[i].ideal_g || 30.0));
  }

  const A_ub = [], b_ub = [];
  const rhi = new Float64Array(nv), rlo = new Float64Array(nv);
  for (let i = 0; i < n; i++) {
    const lu = (items[i].lipidi_100g / 100.0) * unitG[i];
    const pcu = ((items[i].proteine_100g + items[i].carboidrati_100g) / 100.0) * unitG[i];
    rhi[i] = lu - (tr + 0.02) * pcu;
    rlo[i] = -lu + (tr - 0.02) * pcu;
  }
  A_ub.push(rhi, rlo); b_ub.push(0.0, 0.0);

  const rp = new Float64Array(nv);
  for (let i = 0; i < n; i++) rp[i] = (items[i].proteine_100g / 100.0) * unitG[i];
  A_ub.push(rp); b_ub.push(mp);

  const rc = new Float64Array(nv);
  for (let i = 0; i < n; i++) rc[i] = (items[i].carboidrati_100g / 100.0) * unitG[i];
  A_ub.push(rc); b_ub.push(mc + 0.25);

  const baseBounds = [
    ...bounds,
    ...Array.from({ length: 2 * n }, () => [0.0, null]),
    [0.0, 6.0],
    [0.0, tk * 0.38],
  ];

  // Enumerate integer egg variables (usually 0 or 1 egg var with domain 1..3 -> exact MILP)
  const intIdx = [];
  for (let i = 0; i < n; i++) if (integrality[i] === 1) intIdx.push(i);

  let best = null;
  const recurse = (pos, curBounds) => {
    if (pos === intIdx.length) {
      const res = solveLpPureJs(c, A_ub, b_ub, A_eq, b_eq, curBounds);
      if (res.ok && (!best || res.objVal < best.objVal)) best = res;
      return;
    }
    const idx = intIdx[pos];
    const lo = Math.ceil(bounds[idx][0]), hi = Math.floor(bounds[idx][1]);
    for (let v = lo; v <= hi; v++) {
      const nb = curBounds.map(b => [...b]);
      nb[idx] = [v, v];
      recurse(pos + 1, nb);
    }
  };
  recurse(0, baseBounds);
  return best ? { ok: true, x: Array.from(best.x.slice(0, n)) } : { ok: false };
}

export class SharedSolver {
  async solve(items, target) {
    const t0 = performance.now();
    const n = items.length;
    if (n < 2) return { ok: false, reason: "Servono almeno 2 ingredienti.", ms: 0 };

    const tk = Number(target.kcal), tr = Number(target.ratio), mp = Number(target.proteine), mc = Number(target.carboidrati);
    if (!items.some(it => it.ratio >= Math.max(3.5, tr) || it.lipidi_100g >= 35.0)) {
      return { ok: false, reason: `Manca un grasso concentrato (olio/burro/maionese/panna/mascarpone) per Ratio ${tr}:1.`, ms: 0 };
    }

    const unitG = [], integrality = [], bounds = [];
    for (const it of items) {
      const nm = it.nome.toUpperCase();
      const isEgg = Boolean(it.is_discrete_egg) || ((nm.includes("UOVA") || nm.includes("UOVO")) && nm.includes("GALLINA") && (nm.includes("INTERE") || nm.includes("INTERO")));
      const ep = 55.0 * it.proteine_100g / 100.0;
      if (isEgg && ep <= mp * 0.92) {
        unitG.push(55.0);
        integrality.push(1);
        bounds.push([1.0, Math.max(1, Math.min(3, Math.floor(mp / Math.max(ep, 0.1))))]);
      } else {
        unitG.push(1.0);
        integrality.push(0);
        let lb = Number(it.min_g ?? 3.0), ub = Number(it.max_g ?? 160.0);
        if (!it.custom_bounds) {
          if (nm.includes("CACAO")) { lb = 2.0; ub = 8.0; }
          else if (["RISO ZEN", "SHIRATAKI", "RIGATAKI"].some(k => nm.includes(k))) { lb = 45.0; ub = 150.0; }
          else if (["BURRO", "OLIO", "MAIONESE"].some(k => nm.includes(k))) { lb = 3.0; ub = tk >= 450 ? 55.0 : 40.0; }
          else if (["PANNA", "MASCARPONE"].some(k => nm.includes(k))) { lb = 8.0; ub = 75.0; }
          else if (["ERBA CIPOLLINA", "ROSMARINO", "SALVIA", "TIMO", "ORIGANO", "MENTA", "ZENZERO", "AGLIO", "SCALOGNO", "LIMONE", "SCORZA", "PREZZEMOLO", "BASILICO"].some(k => nm.includes(k))) { lb = 2.0; ub = 20.0; }
          else if (nm.includes("CIPOLLA") || nm.includes("CIPOLLE")) { lb = 3.0; ub = 60.0; }
        }
        bounds.push([lb, Math.max(ub, lb + 5.0)]);
      }
    }

    let xVals = null;
    const highs = await loadHighsWasm();
    if (highs) {
      try {
        const lpStr = buildCplexLp(items, target, unitG, integrality, bounds);
        const sol = highs.solve(lpStr);
        if (sol && sol.Status === "Optimal" && sol.Columns) {
          xVals = items.map((_, i) => Number(sol.Columns[`x${i}`]?.Primal ?? 0));
        }
      } catch (e) {
        console.warn("HiGHS WASM fallback to JS Simplex:", e);
      }
    }

    if (!xVals) {
      const fb = solveWithFallback(items, target, unitG, integrality, bounds);
      if (fb.ok) xVals = fb.x;
    }

    const ms = Math.round((performance.now() - t0) * 100) / 100;
    if (!xVals) {
      return {
        ok: false,
        reason: `Infeasible su ${tk} kcal / Ratio ${tr}:1 / MaxProt ${mp}g: abbassa min_g (5g) o semplifica ingredienti.`,
        ms,
      };
    }

    const ings = [];
    let ks = 0, ls = 0, ps = 0, cs = 0;
    for (let i = 0; i < n; i++) {
      const it = items[i];
      const g = Math.round(xVals[i] * unitG[i] * 10) / 10;
      const ki = Math.round((it.kcal_100g * g) / 100 * 100) / 100;
      const li = Math.round((it.lipidi_100g * g) / 100 * 100) / 100;
      const pi = Math.round((it.proteine_100g * g) / 100 * 100) / 100;
      const ci = Math.round((it.carboidrati_100g * g) / 100 * 100) / 100;
      ks += ki; ls += li; ps += pi; cs += ci;
      ings.push({
        id: it.canonical_id || "OPEN",
        nome: it.nome,
        quantita_g: g,
        milp_note: integrality[i] === 1 ? ` (${Math.round(xVals[i])} uova intere MILP)` : "",
        kcal: ki, lipidi_g: li, proteine_g: pi, carboidrati_g: ci,
        est_100g: { L: it.lipidi_100g, P: it.proteine_100g, C: it.carboidrati_100g },
        solo_crudo: Boolean(it.solo_crudo),
      });
    }
    return {
      ok: true,
      ms,
      backend: solverBackendName,
      ingredienti: ings,
      macro: {
        kcal: Math.round(ks * 10) / 10,
        lipidi_g: Math.round(ls * 100) / 100,
        proteine_g: Math.round(ps * 100) / 100,
        carboidrati_g: Math.round(cs * 100) / 100,
        ratio: (ps + cs) > 0 ? Math.round((ls / (ps + cs)) * 100) / 100 : 0.0,
      },
    };
  }
}

const HEAT_VERBS = ["forno", "inforn", "180°", "160°", "200°", "frigg", "fritt", "soffrigg", "grigli", "rosolar", "rosola"];
const FOOD_WATCHLIST = {
  pane: ["PANE", "PANINO"], pasta: ["PASTA", "RIGATAKI", "SHIRATAKI"], riso: ["RISO"],
  patate: ["PATAT"], avocado: ["AVOCADO"], maionese: ["MAIONESE"], lattuga: ["LATTUGA"],
  spinaci: ["SPINACI"], zucchine: ["ZUCCHIN"], melanzane: ["MELANZAN"], peperoni: ["PEPERON"],
  pomodori: ["POMODOR"], carote: ["CAROT"], funghi: ["FUNGH"], limone: ["LIMONE"],
  burro: ["BURRO"], panna: ["PANNA"], mascarpone: ["MASCARPONE"], philadelphia: ["PHILADELPHIA"],
  parmigiano: ["PARMIGIANO", "GRANA"], mozzarella: ["MOZZARELLA"], ricotta: ["RICOTTA"],
  yogurt: ["YOGURT"], latte: ["LATTE"], uova: ["UOV"], pollo: ["POLLO"], tacchino: ["TACCHINO"],
  salmone: ["SALMONE"], tonno: ["TONNO"], gamberi: ["GAMBER"], vitello: ["VITELLO", "BOVINO"],
  manzo: ["MANZO", "BOVINO"], maiale: ["SUINO", "MAIALE", "SALSICCIA", "PANCETTA"], bresaola: ["BRESAOLA"],
  prosciutto: ["PROSCIUTTO"], noci: ["NOCI"], mandorle: ["MANDORL"], nocciole: ["NOCCIOL"],
  cacao: ["CACAO"], cioccolato: ["CIOCCOLAT"], fragole: ["FRAGOL"], banana: ["BANANA"],
  miele: ["MIELE"], zucchero: ["ZUCCHERO"], farina: ["FARINA"], pesto: ["PESTO"],
  olive: ["OLIVE"], vino: ["VINO"], birra: ["BIRRA"], liquore: ["LIQUOR"], rum: ["RUM"]
};

export class Layer3Verifier {
  verify(text, ings) {
    const issues = [];
    const tl = String(text || "").trim().toLowerCase();
    if (!tl || tl.length < 30) return { ok: false, issues: ["Procedimento mancante o troncato."] };
    const cb = ings.map(i => i.nome.toUpperCase()).join(" ");
    const leaked = [];
    for (const [w, stems] of Object.entries(FOOD_WATCHLIST)) {
      const rx = new RegExp(`\\b${w}\\b`, "i");
      if (rx.test(tl) && !stems.some(st => cb.includes(st))) leaked.push(w);
    }
    if (leaked.length) issues.push(`Alimenti extra citati: ${leaked.join(", ")}`);
    for (const i of ings) {
      if (i.solo_crudo) {
        const fw = i.nome.toLowerCase().split(/[,(]/)[0].trim().split(/\s+/)[0];
        if (fw.length >= 4) {
          for (const s of tl.split(/[.!?\n]+/)) {
            if (s.includes(fw) && HEAT_VERBS.some(h => s.includes(h)) && !s.includes("crudo") && !s.includes("dopo")) {
              issues.push(`'${i.nome}' va solo a crudo.`);
              break;
            }
          }
        }
      }
    }
    return { ok: issues.length === 0, issues };
  }
}
