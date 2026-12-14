/**
 * Ketonet AI v2 — Frontend Controller (Vendor-Agnostic 3-Slot BYOK + History Drawer)
 */

import { ClinicalKnowledgeBase } from "./kb.js";
import { ThreeWayHub } from "./engines.js";
import {
  loadVault, saveVault, clearVault, hasAnyKey,
  getActiveProviders, detectProviderFromKey, providerDisplayName, resolveSlotForColumn
} from "./vault.js";
import { listProviderModels } from "./llm.js";

const LOG_STORAGE_KEY = "ketonet_3way_logs_v2";

const kb = new ClinicalKnowledgeBase();
const hub = new ThreeWayHub(kb);

let vault = loadVault();
let logs = loadLogs();
let adulto = true;
let ratio = 3.0;
let senzaLattosio = false;
let currentTab = "all";
let lastReqId = "";
let lastQuery = "";

function loadLogs() {
  try { return JSON.parse(localStorage.getItem(LOG_STORAGE_KEY) || "[]"); }
  catch { return []; }
}
function persistLogs() {
  try { localStorage.setItem(LOG_STORAGE_KEY, JSON.stringify(logs)); } catch {}
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}
function pctBar(val, max) {
  return (!max || max <= 0) ? 0 : Math.max(0, Math.min(100, Math.round((val / max) * 100)));
}

function updateTopBadges() {
  const dot = document.getElementById("vaultDot");
  const txt = document.getElementById("vaultTxt");
  const active = getActiveProviders(vault);
  const unlocked = kb.foods.length > 0;

  if (unlocked && active.length) {
    dot.className = "dot";
    txt.textContent = `Pronto · ${kb.foods.length} BDA`;
    document.getElementById("openVaultBtn").classList.remove("highlight");
  } else if (!unlocked) {
    dot.className = "dot offline";
    txt.textContent = "Dataset bloccato (AES-256)";
    document.getElementById("openVaultBtn").classList.add("highlight");
  } else {
    dot.className = "dot warn";
    txt.textContent = `Inserisci API Key · ${kb.foods.length} BDA`;
    document.getElementById("openVaultBtn").classList.add("highlight");
  }

  const runs = logs.filter(l => l.type === "compare");
  const spend = runs.reduce((s, r) => s + (r.total_cost_usd || 0), 0);
  document.getElementById("spendBox").textContent = `$${spend.toFixed(4)} · ${runs.length} run`;

  // Update active slot summary chips in header
  for (let i = 0; i < 3; i++) {
    const chip = document.getElementById(`slotChip${i}`);
    const eff = resolveSlotForColumn(vault, i);
    const colLbl = ["Col 1", "Col 2", "Col 3"][i];
    if (eff && eff.key) {
      const pName = providerDisplayName(eff.provider || detectProviderFromKey(eff.key));
      const mShort = eff.model ? eff.model.split("/").pop().slice(0, 18) : "Auto";
      chip.innerHTML = `<span class="sdot"></span>${colLbl}: <b>${esc(pName)}</b> (${esc(mShort)})`;
    } else {
      chip.innerHTML = `<span class="sdot"></span>${colLbl}: —`;
    }
  }
}

// Theme
function initTheme() {
  const saved = localStorage.getItem("ketonet_theme");
  if (saved === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
    document.getElementById("themeBtn").textContent = "☀️";
  }
}
function toggleTheme() {
  const html = document.documentElement;
  const next = html.getAttribute("data-theme") === "dark" ? "light" : "dark";
  html.setAttribute("data-theme", next);
  localStorage.setItem("ketonet_theme", next);
  document.getElementById("themeBtn").textContent = next === "dark" ? "☀️" : "🌙";
}

// Uniform 3-Slot Vault Modal
function updateSlotBadge(idx) {
  const keyVal = document.getElementById(`slotKey${idx}`).value.trim();
  const badge = document.getElementById(`slotProv${idx}`);
  if (!keyVal) {
    badge.className = "badge";
    badge.textContent = idx === 0 ? "Nessuna chiave" : `Eredita da #${idx}`;
  } else {
    const prov = detectProviderFromKey(keyVal);
    badge.className = "badge info";
    badge.textContent = `Rilevato: ${providerDisplayName(prov)}`;
  }
}

function populateModelSelect(idx, models, selected = "") {
  const sel = document.getElementById(`slotModel${idx}`);
  sel.innerHTML = `<option value="">Modello: Auto</option>`;
  for (const m of models) {
    const opt = document.createElement("option");
    opt.value = m;
    opt.textContent = m;
    if (m === selected) opt.selected = true;
    sel.appendChild(opt);
  }
  if (selected && !models.includes(selected)) {
    const opt = document.createElement("option");
    opt.value = selected;
    opt.textContent = selected;
    opt.selected = true;
    sel.appendChild(opt);
  }
}

function openVaultModal() {
  document.getElementById("vDatasetPwd").value = vault.datasetPassword || "";
  const stDs = document.getElementById("stDataset");
  if (kb.foods.length > 0) {
    stDs.className = "vault-status ok";
    stDs.textContent = `✓ Sbloccato in RAM: ${kb.foods.length} alimenti BDA · ${kb.recipes.length} ricette.`;
  } else {
    stDs.className = "vault-status";
    stDs.textContent = "Dataset cifrato AES-256-GCM: inserisci la password per decifrarlo in RAM.";
  }

  for (let i = 0; i < 3; i++) {
    const s = vault.slots[i] || { key: "", model: "" };
    document.getElementById(`slotKey${i}`).value = s.key || "";
    populateModelSelect(i, s.model ? [s.model] : [], s.model || "");
    updateSlotBadge(i);
    const st = document.getElementById(`slotSt${i}`);
    st.className = "vault-status";
    st.textContent = s.key ? "Chiave salvata nel browser." : (i === 0 ? "Incolla una chiave qualsiasi (OpenAI, Anthropic, Groq, Gemini, OpenRouter)." : "Opzionale: lascia vuoto per riusare la chiave precedente.");
  }

  document.getElementById("vPersist").checked = Boolean(vault.persist);
  document.getElementById("vaultModal").classList.add("open");
}

function closeVaultModal() {
  document.getElementById("vaultModal").classList.remove("open");
}

async function unlockDatasetFromUi(silent = false) {
  const pwd = document.getElementById("vDatasetPwd").value.trim();
  const st = document.getElementById("stDataset");
  if (!pwd) {
    if (!silent) { st.className = "vault-status err"; st.textContent = "Inserisci la password del dataset."; }
    return false;
  }
  st.className = "vault-status";
  st.textContent = "Decifratura AES-256-GCM in corso...";
  try {
    const res = await kb.loadEncryptedVault(pwd);
    st.className = "vault-status ok";
    st.textContent = `✓ Sbloccato in RAM: ${res.foods} alimenti BDA · ${res.recipes} ricette.`;
    vault = saveVault({ ...vault, datasetPassword: pwd });
    updateTopBadges();
    return true;
  } catch (e) {
    st.className = "vault-status err";
    st.textContent = `✕ ${e.message || e}`;
    return false;
  }
}

async function verifySlot(idx) {
  const key = document.getElementById(`slotKey${idx}`).value.trim();
  const st = document.getElementById(`slotSt${idx}`);
  if (!key) {
    st.className = "vault-status err";
    st.textContent = "Incolla prima una chiave API in questo campo.";
    return;
  }
  const prov = detectProviderFromKey(key);
  updateSlotBadge(idx);
  st.className = "vault-status";
  st.textContent = `Verifica connessione su ${providerDisplayName(prov)}...`;
  try {
    const models = await listProviderModels(prov, key);
    const curSel = document.getElementById(`slotModel${idx}`).value;
    populateModelSelect(idx, models, curSel);
    st.className = "vault-status ok";
    st.textContent = `✓ ${providerDisplayName(prov)} connesso (${models.length} modelli disponibili).`;
  } catch (e) {
    st.className = "vault-status err";
    st.textContent = `✕ Errore ${providerDisplayName(prov)}: ${String(e.message || e).slice(0, 140)}`;
  }
}

async function saveVaultFromUi() {
  const pwd = document.getElementById("vDatasetPwd").value.trim();
  if (kb.foods.length === 0 && pwd) {
    const ok = await unlockDatasetFromUi(false);
    if (!ok) return;
  }
  const slots = [0, 1, 2].map(i => {
    const key = document.getElementById(`slotKey${i}`).value.trim();
    const model = document.getElementById(`slotModel${i}`).value.trim();
    return { key, model, provider: key ? detectProviderFromKey(key) : "" };
  });
  vault = saveVault({
    datasetPassword: pwd,
    persist: document.getElementById("vPersist").checked,
    slots,
  });
  updateTopBadges();
  closeVaultModal();
}

function wipeVaultFromUi() {
  vault = clearVault();
  document.getElementById("vDatasetPwd").value = "";
  for (let i = 0; i < 3; i++) {
    document.getElementById(`slotKey${i}`).value = "";
    populateModelSelect(i, [], "");
    updateSlotBadge(i);
    const st = document.getElementById(`slotSt${i}`);
    st.className = "vault-status";
    st.textContent = "Chiave rimossa.";
  }
  updateTopBadges();
}

// History Drawer
function openHistoryDrawer() {
  const list = document.getElementById("histList");
  const runs = logs.filter(l => l.type === "compare").slice().reverse();
  if (!runs.length) {
    list.innerHTML = `<div class="vault-status">Nessun test salvato in questa sessione.</div>`;
  } else {
    list.innerHTML = runs.map((run, i) => {
      const dt = new Date(run.ts * 1000).toLocaleString("it-IT", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
      const okCount = (run.results || []).filter(r => r.status === "OPTIMAL").length;
      return `
        <button class="hist-item" data-req="${esc(run.request_id)}">
          <div class="hist-q">“${esc(run.query)}”</div>
          <div class="hist-meta mono">
            <span>${dt} · ${okCount}/3 OPTIMAL</span>
            <span>$${(run.total_cost_usd || 0).toFixed(4)}</span>
          </div>
        </button>`;
    }).join("");
    list.querySelectorAll(".hist-item").forEach(btn => {
      btn.addEventListener("click", () => {
        const found = logs.find(l => l.type === "compare" && l.request_id === btn.dataset.req);
        if (found) {
          lastReqId = found.request_id;
          lastQuery = found.query;
          renderCards(found);
          closeHistoryDrawer();
        }
      });
    });
  }
  document.getElementById("historyDrawer").classList.add("open");
}
function closeHistoryDrawer() { document.getElementById("historyDrawer").classList.remove("open"); }
function clearHistory() {
  if (!confirm("Vuoi cancellare tutta la cronologia dei test salvati in questo browser?")) return;
  logs = [];
  persistLogs();
  updateTopBadges();
  openHistoryDrawer();
}

// Local Dataset Loader
function openDataModal() { document.getElementById("dataModal").classList.add("open"); }
function closeDataModal() { document.getElementById("dataModal").classList.remove("open"); }
async function handleLocalJsonFiles(fileList) {
  const st = document.getElementById("dataStatus");
  let rawFoods = null, rawRecipes = [], rawSetups = [];
  for (const file of fileList) {
    try {
      const parsed = JSON.parse(await file.text());
      const nm = file.name.toLowerCase();
      if (nm.includes("catalogo") || nm.includes("alimenti")) rawFoods = parsed;
      else if (nm.includes("ricett")) rawRecipes = parsed;
      else if (nm.includes("setup") || nm.includes("profil")) rawSetups = parsed;
      else if (Array.isArray(parsed) && parsed[0]?.lipidi_100g !== undefined) rawFoods = parsed;
    } catch (e) {
      st.className = "vault-status err";
      st.textContent = `Errore lettura ${file.name}: ${e.message}`;
      return;
    }
  }
  if (!rawFoods) {
    st.className = "vault-status err";
    st.textContent = "Seleziona almeno master_catalogo_alimenti.json.";
    return;
  }
  kb.loadFromObjects(rawFoods, rawRecipes, rawSetups, "Dataset Locale Caricato");
  st.className = "vault-status ok";
  st.textContent = `✓ Caricati in RAM: ${kb.foods.length} alimenti BDA · ${kb.recipes.length} ricette.`;
  updateTopBadges();
}

// Export JSONL & CSV
function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
function exportJsonl() {
  if (!logs.length) { alert("Nessun test eseguito ancora in questa sessione."); return; }
  downloadFile("compare_3way_log.jsonl", logs.map(l => JSON.stringify(l)).join("\n") + "\n", "application/x-ndjson");
}
function exportCsv() {
  const runs = logs.filter(l => l.type === "compare");
  if (!runs.length) { alert("Nessun test eseguito ancora."); return; }
  const votesMap = new Map();
  for (const v of logs.filter(l => l.type === "vote")) votesMap.set(`${v.request_id}:${v.engine}`, v.vote);
  const header = ["request_id", "query", "engine", "model", "status", "latency_s", "cost_usd", "attempts", "kcal", "target_kcal", "ratio", "target_ratio", "prot_g", "max_prot_g", "carb_g", "layer3", "gigo_delta_ratio", "vote"];
  const rows = [header.join(",")];
  for (const run of runs) {
    for (const r of run.results) {
      const row = [
        run.request_id, run.query, r.engine, r.model, r.status, r.latency_s ?? "", r.cost_usd ?? 0,
        r.attempts ?? "", r.macro?.kcal ?? "", r.target?.kcal ?? "", r.macro?.ratio ?? "",
        r.target?.ratio ?? "", r.macro?.proteine_g ?? "", r.target?.proteine ?? "",
        r.macro?.carboidrati_g ?? "", r.layer3 ?? "", r.gigo?.delta_ratio ?? "",
        votesMap.get(`${run.request_id}:${r.engine}`) || "",
      ].map(v => `"${String(v).replace(/"/g, '""')}"`);
      rows.push(row.join(","));
    }
  }
  downloadFile("ketonet_3way_benchmark.csv", rows.join("\n"), "text/csv;charset=utf-8;");
}

// Run 3-Way Query
async function sendQuery() {
  const inp = document.getElementById("qIn");
  const q = inp.value.trim();
  if (!q) return;
  if (kb.foods.length === 0 || !hasAnyKey(vault)) {
    openVaultModal();
    return;
  }
  const btn = document.getElementById("sendBtn");
  btn.disabled = true;
  document.getElementById("stage").innerHTML = `
    <div class="summary-strip">
      <div class="summary-q">Elaborazione parallela: “${esc(q)}”</div>
      <div class="summary-kpis mono">
        <span class="skpi">${adulto ? "Adulto" : "Pediatrico"} · Ratio ${ratio}:1${senzaLattosio ? " · Senza Lattosio" : ""}</span>
      </div>
    </div>
    <div class="grid">
      <div class="skel"><b>1. Baseline (v5 PRO)</b><span>NLU → RAG BDA → HiGHS L1-MILP → Layer 3</span></div>
      <div class="skel"><b>2. Ver. A (GLUT-1 su BDA)</b><span>Ragionamento clinico GLUT-1 su catalogo certificato</span></div>
      <div class="skel"><b>3. Ver. B (Open-Domain)</b><span>Scelta libera + HiGHS + Audit GIGO vs BDA</span></div>
    </div>`;

  try {
    const data = await hub.runAll3(q, adulto, ratio, senzaLattosio, vault);
    lastReqId = data.request_id;
    lastQuery = data.query;
    logs.push(data);
    persistLogs();
    updateTopBadges();
    renderCards(data);
  } catch (e) {
    document.getElementById("stage").innerHTML =
      `<div class="callout err" style="margin-top:12px"><b>Errore esecuzione:</b> ${esc(e.message || e)}</div>`;
  } finally {
    btn.disabled = false;
  }
}

function buildCopyText(r) {
  const lines = [
    `${r.title} (${r.model})`,
    `Macro: ${r.macro.kcal}/${r.target.kcal} kcal | Ratio ${r.macro.ratio}:1 | Prot ${r.macro.proteine_g}/${r.target.proteine}g | Carb ${r.macro.carboidrati_g}/${r.target.carboidrati}g`,
    "",
    "Ingredienti:",
    ...(r.ingredienti || []).map(i => `- ${i.nome}: ${i.quantita_g} g${i.milp_note || ""}`),
    "",
    r.procedure || "",
  ];
  return lines.join("\n");
}

function renderCards(data) {
  const opt = (data.results || []).filter(r => r.status === "OPTIMAL");
  const fastest = opt.length ? opt.reduce((a, b) => (a.latency_s < b.latency_s ? a : b)) : null;
  const gigoRes = (data.results || []).find(r => r.gigo);

  const summary = `
    <div class="summary-strip">
      <div class="summary-q">“${esc(data.query)}”</div>
      <div class="summary-kpis mono">
        <span class="skpi">⏱ Wall ${data.wall_latency_s}s</span>
        <span class="skpi">💰 Run $${data.total_cost_usd.toFixed(4)}</span>
        ${fastest ? `<span class="skpi">⚡ Più veloce: ${esc(fastest.title.split(" ")[0])} (${fastest.latency_s}s)</span>` : ""}
        ${gigoRes ? `<span class="skpi">🔬 ΔRatio GIGO: ${gigoRes.gigo.delta_ratio >= 0 ? "+" : ""}${gigoRes.gigo.delta_ratio}</span>` : ""}
      </div>
    </div>`;

  const html = data.results.map((r, idx) => {
    const costTxt = r.cost_usd > 0 ? `$${r.cost_usd.toFixed(4)}` : "FREE ($0)";
    const stCls = r.status === "OPTIMAL" ? "ok" : (r.status === "BLOCKED_SAFE" || r.status === "SKIPPED" ? "warn" : "err");
    let body = "";

    if (r.status !== "OPTIMAL") {
      body = `<div class="callout ${r.status === "ERROR" || r.status === "FAILED" ? "err" : ""}"><b>${esc(r.status)}</b> — ${esc(r.message)}</div>`;
    } else {
      const m = r.macro, t = r.target;
      const kcalPct = pctBar(m.kcal, t.kcal);
      const protPct = pctBar(m.proteine_g, t.proteine);
      const carbPct = pctBar(m.carboidrati_g, t.carboidrati);
      const ratioOk = Math.abs(m.ratio - t.ratio) <= 0.08;
      const notesHtml = (r.notes || []).map(n => `<div class="callout info">💡 ${esc(n)}</div>`).join("");
      const discHtml = r.disclaimer ? `<div class="callout">⚠️ ${esc(r.disclaimer)}</div>` : "";
      const ingsHtml = (r.ingredienti || []).map(i => {
        const meta = r.engine === "col_open_gigo" && i.est_100g
          ? `<div class="ing-meta mono">Stima/100g · L:${i.est_100g.L} P:${i.est_100g.P} C:${i.est_100g.C}</div>`
          : (i.id ? `<div class="ing-meta mono">${esc(i.id)}${i.milp_note ? " · " + esc(i.milp_note.trim()) : ""}</div>` : "");
        return `<li class="ing-item"><div><div class="ing-name">${esc(i.nome)}</div>${meta}</div><span class="ing-grams mono">${i.quantita_g} g</span></li>`;
      }).join("");

      let gigoHtml = "";
      if (r.gigo) {
        const g = r.gigo;
        const dSign = g.delta_ratio >= 0 ? "+" : "";
        const rows = (g.details || []).map(d => !d.bda_nome
          ? `<div class="gigo-row">• <b>${esc(d.ai_nome)}</b> → nessun match diretto BDA</div>`
          : `<div class="gigo-row">• <b>${esc(d.ai_nome)}</b> ≈ ${esc(d.bda_nome)} <span class="mono">[${esc(d.bda_id)}]</span><br><span class="mono">AI(L/P/C): ${d.ai_100g.L}/${d.ai_100g.P}/${d.ai_100g.C} vs BDA: ${d.bda_100g.L}/${d.bda_100g.P}/${d.bda_100g.C}</span></div>`
        ).join("");
        gigoHtml = `
          <div class="gigo-box">
            <div class="gigo-head"><span>🔬 Audit GIGO vs Catalogo BDA</span><span class="mono">Match ${esc(g.matched)}</span></div>
            <div class="gigo-nums mono">Ratio: AI <b>${g.ai_ratio}:1</b> → BDA <b>${g.bda_ratio}:1</b> (Δ ${dSign}${g.delta_ratio})<br>Prot: ${g.ai_prot}g → ${g.bda_prot}g · Carb: ${g.ai_carb}g → ${g.bda_carb}g</div>
            <details><summary>Mostra confronto voce per voce (${(g.details || []).length})</summary><div class="gigo-rows">${rows}</div></details>
          </div>`;
      }

      body = `
        ${discHtml}${notesHtml}
        <div class="macro-grid">
          <div class="mtile"><div class="mtile-lbl"><span>Energia</span><span class="mono">${kcalPct}%</span></div><div class="mtile-val mono">${m.kcal}<span class="mtile-tgt">/ ${t.kcal} kcal</span></div><div class="bar-track"><div class="bar-fill ${kcalPct >= 85 ? "ok" : "warn"}" style="width:${kcalPct}%"></div></div></div>
          <div class="mtile"><div class="mtile-lbl"><span>Ratio Keto</span><span class="mono">${ratioOk ? "EXACT" : "DELTA"}</span></div><div class="mtile-val mono">${m.ratio}:1<span class="mtile-tgt">tgt ${t.ratio}:1</span></div><div class="bar-track"><div class="bar-fill ${ratioOk ? "ok" : "warn"}" style="width:100%"></div></div></div>
          <div class="mtile"><div class="mtile-lbl"><span>Proteine (Muro)</span><span class="mono">${protPct}%</span></div><div class="mtile-val mono">${m.proteine_g}g<span class="mtile-tgt">/ max ${t.proteine}g</span></div><div class="bar-track"><div class="bar-fill ${m.proteine_g <= t.proteine + 0.05 ? "ok" : "warn"}" style="width:${protPct}%"></div></div></div>
          <div class="mtile"><div class="mtile-lbl"><span>Carboidrati</span><span class="mono">${carbPct}%</span></div><div class="mtile-val mono">${m.carboidrati_g}g<span class="mtile-tgt">/ max ${t.carboidrati}g</span></div><div class="bar-track"><div class="bar-fill ${m.carboidrati_g <= t.carboidrati + 0.25 ? "ok" : "warn"}" style="width:${carbPct}%"></div></div></div>
        </div>
        <div>
          <div class="sec-head"><span class="sec-lbl">Ingredienti certificati (${esc(r.solver_backend || "L1-MILP")} · ${r.solver_ms} ms)</span></div>
          <ul class="ing-list">${ingsHtml}</ul>
        </div>
        <div>
          <div class="sec-head"><span class="sec-lbl">Procedimento culinario verificato</span></div>
          <div class="proc-box">${esc(r.procedure)}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <span class="badge ok">🛡️ L3: ${esc(r.layer3)}</span>
          <span class="badge">🔄 Tent. #${r.attempts}${r.fallback ? " (Fallback)" : ""}</span>
          ${r.originality ? `<span class="badge info">✨ ${esc(r.originality)}</span>` : ""}
        </div>
        ${gigoHtml}`;
    }

    const hideCls = (currentTab !== "all" && currentTab !== idx) ? " hidden-mobile" : "";
    return `
      <article class="card e${idx}${hideCls}">
        <div class="card-head">
          <div><div class="card-title">${esc(r.title)}</div><div class="card-sub">${esc(r.subtitle || "")}<br><span class="mono">${esc(r.model)}</span></div></div>
          <div class="metrics-top mono"><span class="badge ${stCls}">${esc(r.status)}</span><span class="badge">⏱ ${r.latency_s}s</span><span class="badge warn">${costTxt}</span></div>
        </div>
        ${body}
        <div class="card-foot">
          <button class="vbtn" data-eng="${r.engine}" data-vote="best">🏆 Migliore</button>
          <button class="vbtn" data-eng="${r.engine}" data-vote="up">👍</button>
          <button class="vbtn" data-eng="${r.engine}" data-vote="down">👎</button>
          ${r.status === "OPTIMAL" ? `<button class="copy-btn" data-copy-idx="${idx}" title="Copia ricetta">📋</button>` : ""}
        </div>
      </article>`;
  }).join("");

  document.getElementById("stage").innerHTML = `${summary}<div class="grid">${html}</div>`;

  document.querySelectorAll(".vbtn").forEach(btn => {
    btn.addEventListener("click", () => {
      btn.parentElement.querySelectorAll(".vbtn").forEach(b => b.classList.remove("voted"));
      btn.classList.add("voted");
      logs.push({ ts: Date.now() / 1000, type: "vote", request_id: lastReqId, query: lastQuery, engine: btn.dataset.eng, vote: btn.dataset.vote });
      persistLogs();
    });
  });
  document.querySelectorAll(".copy-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const r = data.results[Number(btn.dataset.copyIdx)];
      if (!r) return;
      try {
        await navigator.clipboard.writeText(buildCopyText(r));
        btn.textContent = "✓";
        setTimeout(() => { btn.textContent = "📋"; }, 1400);
      } catch {}
    });
  });
}

function startMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { alert("Dettatura vocale non supportata su questo browser."); return; }
  const rec = new SR();
  rec.lang = "it-IT";
  const mb = document.getElementById("micBtn");
  mb.textContent = "🔴";
  rec.onresult = e => { document.getElementById("qIn").value = e.results[0][0].transcript; };
  rec.onend = () => { mb.textContent = "🎤"; };
  rec.start();
}

// Bootstrap
async function bootstrap() {
  initTheme();
  if (vault.datasetPassword) {
    try { await kb.loadEncryptedVault(vault.datasetPassword); }
    catch (e) { console.warn("Auto-sblocco dataset non riuscito:", e.message); }
  } else {
    try { await kb.loadDefaultFromRepo(); } catch {}
  }
  updateTopBadges();

  document.getElementById("themeBtn").addEventListener("click", toggleTheme);
  document.getElementById("openVaultBtn").addEventListener("click", openVaultModal);
  document.getElementById("heroVaultBtn").addEventListener("click", openVaultModal);
  document.getElementById("closeVaultBtn").addEventListener("click", closeVaultModal);
  document.getElementById("saveVaultBtn").addEventListener("click", saveVaultFromUi);
  document.getElementById("clearVaultBtn").addEventListener("click", wipeVaultFromUi);
  document.getElementById("unlockDatasetBtn").addEventListener("click", () => unlockDatasetFromUi(false));

  for (let i = 0; i < 3; i++) {
    document.getElementById(`slotKey${i}`).addEventListener("input", () => updateSlotBadge(i));
    document.getElementById(`slotTest${i}`).addEventListener("click", () => verifySlot(i));
    document.getElementById(`slotChip${i}`).addEventListener("click", openVaultModal);
    document.getElementById(`slotEye${i}`).addEventListener("click", () => {
      const inp = document.getElementById(`slotKey${i}`);
      inp.type = inp.type === "password" ? "text" : "password";
    });
  }
  document.getElementById("pwdEye").addEventListener("click", () => {
    const inp = document.getElementById("vDatasetPwd");
    inp.type = inp.type === "password" ? "text" : "password";
  });

  document.getElementById("openHistoryBtn").addEventListener("click", openHistoryDrawer);
  document.getElementById("closeHistoryBtn").addEventListener("click", closeHistoryDrawer);
  document.getElementById("clearHistoryBtn").addEventListener("click", clearHistory);

  document.getElementById("openDataBtn").addEventListener("click", openDataModal);
  document.getElementById("closeDataBtn").addEventListener("click", closeDataModal);
  document.getElementById("localJsonInput").addEventListener("change", e => handleLocalJsonFiles(e.target.files));

  document.getElementById("exportJsonlBtn").addEventListener("click", exportJsonl);
  document.getElementById("exportCsvBtn").addEventListener("click", exportCsv);

  document.getElementById("btnPed").addEventListener("click", () => {
    adulto = false;
    document.getElementById("btnPed").classList.add("active");
    document.getElementById("btnAd").classList.remove("active");
  });
  document.getElementById("btnAd").addEventListener("click", () => {
    adulto = true;
    document.getElementById("btnAd").classList.add("active");
    document.getElementById("btnPed").classList.remove("active");
  });
  document.getElementById("btnR3").addEventListener("click", () => {
    ratio = 3.0;
    document.getElementById("btnR3").classList.add("active");
    document.getElementById("btnR4").classList.remove("active");
  });
  document.getElementById("btnR4").addEventListener("click", () => {
    ratio = 4.0;
    document.getElementById("btnR4").classList.add("active");
    document.getElementById("btnR3").classList.remove("active");
  });
  document.getElementById("btnLac").addEventListener("click", () => {
    senzaLattosio = !senzaLattosio;
    document.getElementById("btnLac").classList.toggle("active", senzaLattosio);
  });

  document.querySelectorAll(".chip").forEach(ch => {
    ch.addEventListener("click", () => {
      document.getElementById("qIn").value = ch.dataset.q;
      sendQuery();
    });
  });
  document.querySelectorAll(".mtab").forEach(tab => {
    tab.addEventListener("click", () => {
      const idx = tab.dataset.tab === "all" ? "all" : Number(tab.dataset.tab);
      currentTab = idx;
      document.querySelectorAll(".mtab").forEach(t => t.classList.remove("active"));
      tab.classList.add("active");
      document.querySelectorAll(".card").forEach((c, i) => c.classList.toggle("hidden-mobile", idx !== "all" && idx !== i));
    });
  });

  document.getElementById("sendBtn").addEventListener("click", sendQuery);
  document.getElementById("qIn").addEventListener("keydown", e => { if (e.key === "Enter") sendQuery(); });
  document.getElementById("micBtn").addEventListener("click", startMic);

  document.getElementById("vaultModal").addEventListener("click", e => { if (e.target.id === "vaultModal") closeVaultModal(); });
  document.getElementById("dataModal").addEventListener("click", e => { if (e.target.id === "dataModal") closeDataModal(); });
  document.getElementById("historyDrawer").addEventListener("click", e => { if (e.target.id === "historyDrawer") closeHistoryDrawer(); });
}

bootstrap();
