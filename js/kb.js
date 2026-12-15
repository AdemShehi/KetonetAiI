/**
 * Ketonet AI v3.1 — Clinical Knowledge Base, BM25Okapi Retriever, Jaccard Auditor & Audit GIGO
 * Fixes: dairy name-based guard (blocks untagged Mascarpone/Pesto), egg->mayo & nut exclusion
 * expansion, salumi penalty for fresh meat queries, and strict macro-aware Audit GIGO matching.
 */

export const DEFAULT_PED_PROFILE = {
  colazione: { kcal: 260.0, ratio: 3.0, proteine: 5.5, carboidrati: 3.5 },
  pranzo:    { kcal: 325.0, ratio: 3.0, proteine: 6.5, carboidrati: 4.0 },
  merenda:   { kcal: 175.0, ratio: 3.0, proteine: 2.0, carboidrati: 3.0 },
  cena:      { kcal: 325.0, ratio: 3.0, proteine: 6.5, carboidrati: 4.0 },
};

export const ADULT_PROFILE = {
  colazione: { kcal: 420.0, ratio: 3.0, proteine: 10.5, carboidrati: 4.0 },
  pranzo:    { kcal: 580.0, ratio: 3.0, proteine: 14.5, carboidrati: 5.0 },
  merenda:   { kcal: 260.0, ratio: 3.0, proteine: 5.5,  carboidrati: 3.5 },
  cena:      { kcal: 560.0, ratio: 3.0, proteine: 14.0, carboidrati: 5.0 },
};

export const HIGH_CARB_SWAPS = {
  patate:    ["BDA_344_1", "Patate sostituite con SEDANO RAPA (basso carico glucidico GLUT-1)."],
  patata:    ["BDA_344_1", "Patata sostituita con SEDANO RAPA (basso carico glucidico GLUT-1)."],
  pasta:     ["FOOD_2346", "Pasta di semola sostituita con RIGATAKI ZENPASTA."],
  spaghetti: ["FOOD_2346", "Spaghetti sostituiti con RIGATAKI ZENPASTA."],
  riso:      ["FOOD_2364", "Riso comune sostituito con RISO ZEN."],
  risotto:   ["FOOD_2364", "Risotto classico sostituito con RISO ZEN."],
  pane:      ["FOOD_2106", "Pane comune sostituito con PANE LE GAMBERI."],
  pizza:     ["FOOD_2106", "Pizza tradizionale sostituita con base PANE LE GAMBERI."],
  biscotti:  ["FOOD_1096", "Biscotti classici sostituiti con BISCOTTI LE GAMBERI."],
  zucchero:  ["FOOD_1350", "Zucchero sostituito con ERITRITOLO."],
};

export const HARD_CLINICAL_BAN = [
  "LIQUORE", "LIQUORI", "ALCOL", "VINO ", "VINO,", "BIRRA", "BRANDY", "GRAPPA", "WHISKY",
  "VODKA", "RHUM", "RUM ", "CHAMPAGNE", "COGNAC", "APERITIV", "SPUMANTE", "AMARI ", "MARSALA",
  "ARANCIATA", "COLA", "SCIROPPO", "ZUCCHERO", "MIELE", "CANDIT"
];

export const NICHE_PENALTY = [
  "CORATELLA", "FEGATO", "TRIPPA", "MILZA", "ROGNONE", "POLMONE", "CERVELLO",
  "CUORE,", "LINGUA,", "ANIMELLE", "PICCIONE", "QUAGLIA", "FAGIANO", "CAVALLO",
  "UOVA DI LOMPO", "CAVIALE", "BOTTARGA", "OMOGENEIZZAT", "CARNE IN GELATINA",
  "SIMMENTHAL", "STRUTTO", "KETOCAL", "MELLIN", "IN SCATOLA", "PRESSATA", "SCATOLA", "CONSERVATA"
];

const NICHE_EXPLICIT_KWS = ["CORATELLA", "FEGATO", "TRIPPA", "SCATOLA", "PICCIONE", "CAVALLO", "LOMPO", "CAVIALE"];
export const RAW_ONLY_KWS = ["AVOCADO", "LATTUGA", "MAIONESE", "BRESAOLA", "CETRIOLI", "RUCOLA", "VALERIANA", "RADICCHIO"];

const DAIRY_NAME_KWS = [
  "BURRO", "PANNA", "MASCARPONE", "LATTE", "FORMAGG", "PARMIGIANO", "GRANA",
  "MOZZARELLA", "RICOTTA", "YOGURT", "PHILADELPHIA", "PECORINO", "FETA",
  "GORGONZOLA", "SCAMORZA", "PROVOLONE", "STRACCHINO", "ASIAGO", "FONTINA",
  "EMMENTAL", "CACIOTTA", "PESTO", "ROBIOLA", "CERTOSA", "SOTTILETTE"
];
const DAIRY_SAFE_EXEMPT = ["SENZA LATTOSIO", "DELATTOSAT", "CHIARIFICATO", "GHEE", "COCCO", "MANDORL", "SOIA", "CACAO", "ARACHID"];

export function tokenize(str) {
  return (String(str || "").toLowerCase().match(/[a-zàèéìòù0-9]+/g) || []);
}

export function computeDynamicTarget(base, kcalOv, ratioOv, kg, cm) {
  const t = { ...base };
  if (ratioOv) t.ratio = Number(ratioOv);
  if (kg) {
    const kgn = Number(kg);
    const hCm = cm ? (Number(cm) < 3.0 ? Number(cm) * 100.0 : Number(cm)) : (kgn > 45 ? 178.0 : 125.0);
    const age = kgn > 45 ? 26.0 : 8.0;
    const bmr = 10.0 * kgn + 6.25 * hCm - 5.0 * age + 5.0;
    t.kcal = Math.round(bmr * (kgn > 45 ? 1.55 : 1.40) * 0.34 * 10) / 10;
  }
  if (kcalOv) t.kcal = Number(kcalOv);
  if (kcalOv || ratioOv || kg) {
    const pc = t.kcal / (9.0 * t.ratio + 4.0);
    t.proteine = Math.round(pc * 0.72 * 10) / 10;
    t.carboidrati = Math.round(Math.max(3.5, pc * 0.28) * 10) / 10;
  }
  return t;
}

class BM25Okapi {
  constructor(corpus, k1 = 1.5, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    this.docCount = corpus.length;
    this.docLen = new Float64Array(this.docCount);
    this.termFreqs = new Array(this.docCount);
    const df = new Map();
    let totalLen = 0;

    for (let i = 0; i < this.docCount; i++) {
      const doc = corpus[i];
      this.docLen[i] = doc.length;
      totalLen += doc.length;
      const tf = new Map();
      for (const w of doc) tf.set(w, (tf.get(w) || 0) + 1);
      this.termFreqs[i] = tf;
      for (const w of tf.keys()) df.set(w, (df.get(w) || 0) + 1);
    }
    this.avgdl = this.docCount > 0 ? totalLen / this.docCount : 1;
    this.idf = new Map();
    for (const [w, freq] of df.entries()) {
      const val = Math.log((this.docCount - freq + 0.5) / (freq + 0.5) + 1.0);
      this.idf.set(w, val);
    }
  }

  getScores(queryTokens) {
    const scores = new Float64Array(this.docCount);
    if (!queryTokens.length || !this.docCount) return scores;
    for (const q of queryTokens) {
      const idf = this.idf.get(q);
      if (idf === undefined) continue;
      for (let i = 0; i < this.docCount; i++) {
        const f = this.termFreqs[i].get(q);
        if (!f) continue;
        const denom = f + this.k1 * (1 - this.b + this.b * (this.docLen[i] / this.avgdl));
        scores[i] += idf * ((f * (this.k1 + 1)) / denom);
      }
    }
    return scores;
  }
}

function expandExclusions(esclusi) {
  const expanded = new Set();
  for (const raw of (esclusi || [])) {
    const e = String(raw || "").toUpperCase().trim();
    if (e.length < 3) continue;
    expanded.add(e);
    if (e.includes("UOV")) {
      ["UOV", "TUORL", "ALBUM", "MAIONESE", "FRITTAT"].forEach(x => expanded.add(x));
    }
    if (e.includes("FRUTTA SECCA") || e.includes("NOCI")) {
      ["MANDORL", "NOCI", "NOCCIOL", "PISTACCH", "ARACHID", "ANACARD", "PINOL", "MACADAMIA"].forEach(x => expanded.add(x));
    }
    if (e.includes("PESCE")) {
      ["SALMON", "TONN", "MERLUZZ", "ORATA", "BRANZIN", "SOGLIOL", "SGOMBR", "GAMBER", "ACCIUG", "ALICI", "BACCAL", "PESCE"].forEach(x => expanded.add(x));
    }
  }
  return Array.from(expanded);
}

export class ClinicalKnowledgeBase {
  constructor() {
    this.foods = [];
    this.foodById = new Map();
    this.recipes = [];
    this.pedProfile = { ...DEFAULT_PED_PROFILE };
    this.bm25Foods = null;
    this.bm25Recipes = null;
    this.recipeSets = [];
    this.sourceLabel = "Built-in BDA";
  }

  loadFromObjects(rawFoods, rawRecipes = [], rawSetups = [], sourceLabel = "BDA") {
    this.foods = [];
    this.foodById = new Map();
    this.recipes = [];
    this.pedProfile = { ...DEFAULT_PED_PROFILE };
    this.sourceLabel = sourceLabel;

    const foodList = Array.isArray(rawFoods) ? rawFoods : (rawFoods?.alimenti || []);
    for (const f of foodList) {
      const cid = String(f.canonical_id || f.id || "").trim();
      const nome = String(f.nome || "").trim();
      if (!cid || !nome) continue;
      const nomeUp = nome.toUpperCase();
      if (HARD_CLINICAL_BAN.some(b => nomeUp.includes(b))) continue;

      const m = f.macros_per_100g || f;
      const L = Number(m.lipidi_100g ?? m.lipidi ?? 0) || 0;
      const P = Number(m.proteine_100g ?? m.proteine ?? 0) || 0;
      const C = Number(m.carboidrati_100g ?? m.carboidrati ?? 0) || 0;
      const atw = Math.round((9.0 * L + 4.0 * P + 4.0 * C) * 10) / 10;
      let K = Number(m.kcal_100g ?? m.kcal ?? atw) || atw;
      const tags = Array.isArray(f.tags) ? [...f.tags] : [];
      if (!tags.includes("dolcificante") && f.ruolo_pulp !== "dolcificante_aroma_zero" && atw > 10.0 && Math.abs(K - atw) > 0.15 * atw) {
        K = atw;
      }
      const ratio = (P + C) > 0 ? Math.round((L / (P + C)) * 100) / 100 : (L > 0 ? 99.0 : 0.0);
      const rec = {
        canonical_id: cid,
        nome,
        nome_up: nomeUp,
        lipidi_100g: L,
        proteine_100g: P,
        carboidrati_100g: C,
        kcal_100g: K,
        ratio,
        tags,
        occ: Number(f.statistiche_uso?.occorrenze || 0),
        solo_crudo: RAW_ONLY_KWS.some(k => nomeUp.includes(k)),
        is_niche: NICHE_PENALTY.some(k => nomeUp.includes(k)),
      };
      this.foods.push(rec);
      this.foodById.set(cid, rec);
    }

    const rList = Array.isArray(rawRecipes) ? rawRecipes : (rawRecipes?.ricette || []);
    this.recipes = rList;

    if (Array.isArray(rawSetups) && rawSetups[0]?.pasti_target) {
      const pt = rawSetups[0].pasti_target;
      for (const sl of ["colazione", "pranzo", "merenda", "cena"]) {
        if (pt[sl]) {
          this.pedProfile[sl] = {
            kcal: Number(pt[sl].kcal),
            ratio: Number(pt[sl].ratio),
            proteine: Number(pt[sl].proteine),
            carboidrati: Number(pt[sl].carboidrati),
          };
        }
      }
    }

    this.bm25Foods = new BM25Okapi(this.foods.map(f => tokenize(`${f.nome} ${f.tags.join(" ")}`)));
    this.recipeSets = [];
    const rCorpus = [];
    for (const r of this.recipes) {
      const t = String(r.nome || r.titolo || "Ricetta");
      const ns = (Array.isArray(r.ingredienti_nomi) && r.ingredienti_nomi.length)
        ? r.ingredienti_nomi
        : (r.ingredienti || []).map(x => (typeof x === "object" ? (x.nome || "") : String(x)));
      const set = new Set(ns.filter(Boolean).map(n => String(n).toUpperCase().split(/[,(]/)[0].trim()));
      this.recipeSets.push([t, set]);
      rCorpus.push(tokenize(`${t} ${ns.join(" ")}`));
    }
    this.bm25Recipes = rCorpus.length ? new BM25Okapi(rCorpus) : null;
  }

  async loadEncryptedVault(password) {
    if (!password) throw new Error("Inserisci la password del dataset.");
    const res = await fetch("./data/ketonet_vault.enc");
    if (!res.ok) throw new Error(`File cifrato non trovato (HTTP ${res.status}).`);
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const magic = new TextDecoder().decode(bytes.slice(0, 4));
    if (magic !== "KNV1") throw new Error("Formato vault non valido.");
    const view = new DataView(buf);
    const iterations = view.getUint32(4, false);
    const salt = bytes.slice(8, 24);
    const iv = bytes.slice(24, 36);
    const ciphertext = bytes.slice(36);

    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      "raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]
    );
    const aesKey = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );

    let plainBuf;
    try {
      plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, ciphertext);
    } catch {
      throw new Error("Password errata: impossibile decifrare il dataset clinico.");
    }

    const ds = new DecompressionStream("gzip");
    const stream = new Blob([plainBuf]).stream().pipeThrough(ds);
    const jsonText = await new Response(stream).text();
    const bundle = JSON.parse(jsonText);
    this.loadFromObjects(bundle.foods || [], bundle.recipes || [], bundle.setups || [], "Dataset Cifrato AES-256");
    return { foods: this.foods.length, recipes: this.recipes.length };
  }

  async loadDefaultFromRepo() {
    const fRes = await fetch("./data/master_catalogo_alimenti.json").catch(() => null);
    if (!fRes || !fRes.ok) return false;
    const [rRes, sRes] = await Promise.all([
      fetch("./data/master_ricettario_e_pasti.json").catch(() => null),
      fetch("./data/master_setup_profili.json").catch(() => null),
    ]);
    const rawFoods = await fRes.json();
    const rawRecipes = rRes && rRes.ok ? await rRes.json() : [];
    const rawSetups = sRes && sRes.ok ? await sRes.json() : [];
    this.loadFromObjects(rawFoods, rawRecipes, rawSetups, "Catalogo BDA");
    return true;
  }

  _ok(f, senzaLattosio, expandedEsclusi, dolce, rawQUp = "") {
    if (f.is_niche && !NICHE_EXPLICIT_KWS.some(w => rawQUp.includes(w))) return false;
    const tags = new Set(f.tags);
    if (f.carboidrati_100g > 22.0 && !tags.has("prodotto_keto_specifico") && !tags.has("frutta_secca_semi")) return false;
    if (senzaLattosio) {
      const isExempt = tags.has("senza_lattosio") || DAIRY_SAFE_EXEMPT.some(ex => f.nome_up.includes(ex));
      const isDairyByTag = tags.has("latticini");
      const isDairyByName = DAIRY_NAME_KWS.some(dk => f.nome_up.includes(dk));
      if ((isDairyByTag || isDairyByName) && !isExempt) return false;
    }
    if (expandedEsclusi.some(e => f.nome_up.includes(e))) return false;
    if (dolce && (tags.has("carne") || tags.has("pesce") || tags.has("salumi_insaccati"))) return false;
    return true;
  }

  buildPalette(nlu, rawQ = "", maxP = 65) {
    const { senza_lattosio: sl, esclusi: escl, dolce, ingredienti: ings } = nlu;
    const expandedEscl = expandExclusions(escl);
    const rawQUp = `${rawQ} ${ings.join(" ")}`.toUpperCase();
    const notes = [];
    const pal = new Map();

    for (const term of ings) {
      const tl = term.toLowerCase().trim();
      if (!tl) continue;
      if (HIGH_CARB_SWAPS[tl]) {
        const [sid, note] = HIGH_CARB_SWAPS[tl];
        if (!notes.includes(note)) notes.push(note);
        if (this.foodById.has(sid)) pal.set(sid, this.foodById.get(sid));
        continue;
      }
      const toks = tokenize(tl);
      const scores = this.bm25Foods.getScores(toks);
      const wantsFreshBeef = ["bovino", "manzo", "vitello", "costata", "brasato", "tagliata", "filetto"].some(k => tl.includes(k));
      const wantsSalumi = ["mortadella", "salame", "prosciutto", "bresaola", "wurstel", "pancetta", "guanciale"].some(k => rawQUp.includes(k.toUpperCase()));
      const ranked = [];
      for (let i = 0; i < this.foods.length; i++) {
        const f = this.foods[i];
        if (!this._ok(f, sl, expandedEscl, dolce, rawQUp)) continue;
        const s = scores[i];
        const stem = toks.some(tk => tk.length >= 4 && f.nome_up.toLowerCase().includes(tk.slice(0, -1)));
        if (s <= 0 && !stem) continue;
        let b = (f.canonical_id.startsWith("BDA_") ? 2.5 : 0.0) + Math.min(4.0, Math.pow(f.occ, 0.4) * 0.5);
        if (tl.includes("gamber") && ["LE GAMBERI", "PANE GAMBERI", "CROSTIN"].some(x => f.nome_up.includes(x))) b -= 50.0;
        if (wantsFreshBeef) {
          if (["BOVINO", "MANZO", "VITELLO"].some(k => f.nome_up.includes(k))) b += 6.0;
          if (!wantsSalumi && (f.tags.includes("salumi_insaccati") || ["MORTADELLA", "SALAME", "WURSTEL", "BOLOGNA", "SNACK"].some(k => f.nome_up.includes(k)))) {
            b -= 35.0;
          }
        }
        ranked.push([s + (stem ? 4.0 : 0.0) + b, f]);
      }
      ranked.sort((a, b) => b[0] - a[0]);
      for (const [, f] of ranked.slice(0, 5)) pal.set(f.canonical_id, f);
    }

    const staples = dolce
      ? ["mascarpone", "panna", "crema di cocco", "burro", "olio di cocco", "cacao amaro", "eritritolo", "mandorle", "nocciole", "noci", "uova", "fragole", "lamponi"]
      : ["olio di oliva extravergine", "burro", "maionese", "panna", "parmigiano", "avocado", "zucchine", "spinaci",
         "melanzane", "sedano", "carote", "cipolla", "funghi", "asparagi", "broccoli", "cavolfiore", "finocchi",
         "lattuga", "pomodori", "sedano rapa", "uova", "shirataki", "riso zen", "pesto", "salmone", "pollo", "bovino", "vitello", "gamberi"];

    for (const sq of staples) {
      if (pal.size >= maxP) break;
      const scores = this.bm25Foods.getScores(tokenize(sq));
      const best = [];
      for (let i = 0; i < this.foods.length; i++) {
        const f = this.foods[i];
        if (scores[i] > 0 && this._ok(f, sl, expandedEscl, dolce, rawQUp)) {
          best.push([scores[i] + (f.canonical_id.startsWith("BDA_") ? 2.0 : 0.0), f]);
        }
      }
      best.sort((a, b) => b[0] - a[0]);
      for (const [, f] of best.slice(0, 2)) {
        if (pal.size < maxP) pal.set(f.canonical_id, f);
      }
    }

    const fewShot = [];
    if (this.bm25Recipes && ings.length) {
      const rs = this.bm25Recipes.getScores(tokenize(ings.join(" ")));
      const scored = [];
      for (let i = 0; i < this.recipes.length; i++) {
        if (rs[i] > 0) scored.push([rs[i], this.recipes[i]]);
      }
      scored.sort((a, b) => b[0] - a[0]);
      for (const [, r] of scored.slice(0, 5)) {
        const ns = (Array.isArray(r.ingredienti_nomi) && r.ingredienti_nomi.length)
          ? r.ingredienti_nomi
          : (r.ingredienti || []).map(x => (typeof x === "object" ? (x.nome || "") : String(x)));
        fewShot.push(`${r.nome || r.titolo || "Ricetta"}: ${ns.slice(0, 5).join(", ")}`);
      }
    }
    return { palette: Array.from(pal.values()), notes, fewShot };
  }

  evaluateJaccard(ings) {
    const chosen = new Set(ings.map(i => i.nome.toUpperCase().split(/[,(]/)[0].trim()));
    let bestJ = 0.0, bestTitle = "Nessuna";
    for (const [title, rSet] of this.recipeSets) {
      if (!rSet.size) continue;
      let inter = 0;
      for (const x of chosen) if (rSet.has(x)) inter++;
      const union = chosen.size + rSet.size - inter;
      const j = union > 0 ? inter / union : 0;
      if (j > bestJ) { bestJ = j; bestTitle = title; }
    }
    const label = bestJ < 0.50 ? "Creazione Originale AI" : (bestJ < 0.85 ? "Variante Creativa" : "Match Storico");
    return { pct: Math.round(bestJ * 1000) / 10, label, closest: bestTitle };
  }

  auditGigo(ings, macro) {
    let rL = 0, rP = 0, rC = 0, matched = 0;
    const details = [];
    const beefKw = ["vitello", "manzo", "bovino", "costata", "spalla"];
    const poultryKw = ["pollo", "tacchino"];
    const porkKw = ["suino", "maiale", "salsiccia", "pancetta", "guanciale"];
    const gigoStop = new Set([
      "crudo", "cruda", "fresco", "fresca", "freschi", "fresche",
      "intero", "intera", "interi", "intere", "bianco", "bianca", "rosso", "rossa",
      "verde", "verdi", "nero", "nera", "taglio", "magro", "magra", "marezzato", "marezzata",
      "denocciolato", "denocciolate", "filetto", "tradizionale", "in", "polvere",
      "di", "del", "della", "dello", "con", "al", "alla", "o", "e", "tropea",
      "noce", "fesa", "girello"
    ]);
    const singularMap = {
      uova: "uovo", finocchi: "finocchio", cipolle: "cipolla", carote: "carota",
      pomodori: "pomodoro", melanzane: "melanzana", peperoni: "peperone",
      tuorli: "tuorlo", albumi: "albume"
    };

    for (const ing of ings) {
      const g = ing.quantita_g;
      const cleanNm = ing.nome.replace(/\(.*?\)/g, "").trim().toLowerCase();
      const isBeef = beefKw.some(k => cleanNm.includes(k));
      const isPoultry = poultryKw.some(k => cleanNm.includes(k));
      const isPork = porkKw.some(k => cleanNm.includes(k));
      const isMeat = isBeef || isPoultry || isPork;
      const isEgg = cleanNm.includes("uov") || cleanNm.includes("tuorl") || cleanNm.includes("album");
      const isCream = (cleanNm.includes("panna") || cleanNm.includes("crema")) && ing.est_100g.L < 92.0;

      const rawToks = tokenize(cleanNm).map(t => singularMap[t] || t);
      const filtered = rawToks.filter(t => !gigoStop.has(t) && t.length >= 3);
      const queryToks = filtered.length ? filtered : rawToks;
      const scores = this.bm25Foods.getScores(queryToks);

      let bi = -1, bs = -999.0;
      for (let i = 0; i < this.foods.length; i++) {
        const sc = scores[i];
        if (sc <= 1.0) continue;
        const f = this.foods[i];
        const nu = f.nome_up;

        // Require at least one stem overlap with primary content tokens
        const hasStem = queryToks.some(tk => tk.length >= 4 && nu.includes(tk.slice(0, -1).toUpperCase()));
        if (!hasStem && !queryToks.some(tk => nu.includes(tk.toUpperCase()))) continue;

        // Strict macro-sanity guardrails (prevents Cipolla -> Nuvola Zero Snack, Spinaci -> Datteri, etc.)
        if (ing.est_100g.P > 12.0 && f.proteine_100g < 10.0) continue;
        if (ing.est_100g.P > 10.0 && f.proteine_100g < 5.0) continue;
        if (ing.est_100g.L > 70.0 && f.lipidi_100g < 50.0) continue;
        if (ing.est_100g.L < 3.0 && ing.est_100g.P < 5.0 && (f.lipidi_100g > 10.0 || f.proteine_100g > 10.0)) continue;
        if (ing.est_100g.C < 10.0 && f.carboidrati_100g > 25.0) continue;

        // Semantic category guardrails
        if (isEgg && !["UOV", "TUORL", "ALBUM"].some(w => nu.includes(w))) continue;
        if (isCream && nu.includes("OLIO") && f.lipidi_100g > 95.0) continue;
        if (isMeat && ["MOSCATA", "SPEZIE", "NOCI", "MANDORL", "NOCCIOL", "PESCE", "SALMONE", "TONNO", "SNACK"].some(sp => nu.includes(sp))) continue;
        if (isBeef && ["TACCHINO", "POLLO", "SUINO", "MAIALE", "MORTADELLA"].some(w => nu.includes(w))) continue;
        if (isPoultry && ["BOVINO", "VITELLO", "MANZO", "SUINO", "MAIALE"].some(w => nu.includes(w))) continue;
        if (isPork && ["BOVINO", "VITELLO", "MANZO", "POLLO", "TACCHINO"].some(w => nu.includes(w))) continue;

        let adj = sc + (f.canonical_id.startsWith("BDA_") ? 2.5 : 0.0) - (f.is_niche ? 18.0 : 0.0);
        if (isBeef && ["VITELLO", "BOVINO", "MANZO"].some(w => nu.includes(w))) adj += 4.0;
        if (adj > bs) { bs = adj; bi = i; }
      }

      if (bi >= 0) {
        const bf = this.foods[bi];
        matched++;
        rL += (bf.lipidi_100g * g) / 100.0;
        rP += (bf.proteine_100g * g) / 100.0;
        rC += (bf.carboidrati_100g * g) / 100.0;
        details.push({
          ai_nome: ing.nome,
          bda_nome: bf.nome,
          bda_id: bf.canonical_id,
          ai_100g: ing.est_100g,
          bda_100g: { L: bf.lipidi_100g, P: bf.proteine_100g, C: bf.carboidrati_100g },
        });
      } else {
        rL += ing.lipidi_g;
        rP += ing.proteine_g;
        rC += ing.carboidrati_g;
        details.push({
          ai_nome: ing.nome, bda_nome: null, bda_id: null,
          ai_100g: ing.est_100g, bda_100g: null,
        });
      }
    }

    const rr = (rP + rC) > 0 ? Math.round((rL / (rP + rC)) * 100) / 100 : 0.0;
    return {
      matched: `${matched}/${ings.length}`,
      ai_ratio: macro.ratio,
      bda_ratio: rr,
      delta_ratio: Math.round((rr - macro.ratio) * 100) / 100,
      ai_prot: macro.proteine_g,
      bda_prot: Math.round(rP * 100) / 100,
      delta_prot: Math.round((rP - macro.proteine_g) * 100) / 100,
      ai_carb: macro.carboidrati_g,
      bda_carb: Math.round(rC * 100) / 100,
      delta_carb: Math.round((rC - macro.carboidrati_g) * 100) / 100,
      details,
    };
  }
}
