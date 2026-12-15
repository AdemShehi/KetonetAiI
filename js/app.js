/**
 * Ketonet AI v3 — Minimalist Clinical Benchmark Controller
 * Supports selective 1/2/3 engine ON/OFF switches, vendor-agnostic 3-slot keys,
 * AES-256-GCM vault unlock, adaptive column grid, and local history/export.
 */

import { ClinicalKnowledgeBase } from "./kb.js?v=3.2";
import { ThreeWayHub } from "./engines.js?v=3.2";
import {
  loadVault, saveVault, clearVault, hasAnyKey,
  detectProviderFromKey, providerDisplayName, resolveSlotForColumn
} from "./vault.js?v=3.2";
import { listProviderModels } from "./llm.js?v=3.2";

const LOG_STORAGE_KEY = "ketonet_3way_logs_v2";

const kb = new ClinicalKnowledgeBase();
const hub = new ThreeWayHub(kb);

let vault = loadVault();
let logs = loadLogs();
let adulto = true;
let ratio = 3.0;
let senzaLattosio = false;
let lastReqId = "";
let lastQuery = "";

const SUN_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`;
const MOON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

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

function updateUIState() {
  const dot = document.getElementById("vaultDot");
  const txt = document.getElementById("vaultTxt");
  const btn = document.getElementById("openVaultBtn");
  const unlocked = kb.foods.length > 0;
  const keyed = hasAnyKey(vault);

  if (unlocked && keyed) {
    dot.className = "dot";
    txt.textContent = `Chiavi · ${kb.foods.length} BDA`;
    btn.classList.remove("needs-action");
  } else if (!unlocked) {
    dot.className = "dot off";
    txt.textContent = "Dataset bloccato";
    btn.classList.add("needs-action");
  } else {
    dot.className = "dot warn";
    txt.textContent = "Inserisci chiave API";
    btn.classList.add("needs-action");
  }

  const runs = logs.filter(l => l.type === "compare");
  const spend = runs.reduce((s, r) => s + (r.total_cost_usd || 0), 0);
  document.getElementById("spendBox").textContent = `$${spend.toFixed(4)} · ${runs.length} run`;

  // Update 3 Engine ON/OFF switches & send button label
  let activeCount = 0;
  for (let i = 0; i < 3; i++) {
    const on = Boolean(vault.enabledEngines[i]);
    if (on) activeCount++;
    const tog = document.getElementById(`engTog${i}`);
    tog.classList.toggle("on", on);
    tog.setAttribute("aria-pressed", String(on));

    const eff = resolveSlotForColumn(vault, i);
    const sub = document.getElementById(`engSub${i}`);
    if (eff && eff.key) {
      const pName = providerDisplayName(eff.provider || detectProviderFromKey(eff.key));
      sub.textContent = on ? pName : "OFF";
    } else {
      sub.textContent = on ? "" : "OFF";
    }
  }

  const sendBtn = document.getElementById("sendBtn");
  if (!sendBtn.disabled) {
    sendBtn.textContent = activeCount === 1 ? "Genera ricetta" : `Confronta ${activeCount} motori`;
  }
}

function toggleEngine(idx) {
  const next = [...vault.enabledEngines];
  const activeNow = next.filter(Boolean).length;
  if (next[idx] && activeNow <= 1) return; // keep at least 1 engine enabled
  next[idx] = !next[idx];
  vault = saveVault({ ...vault, enabledEngines: next });
  updateUIState();
}

// Theme
function initTheme() {
  const saved = localStorage.getItem("ketonet_theme");
  const isDark = saved === "dark";
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  document.getElementById("themeBtn").innerHTML = isDark ? SUN_SVG : MOON_SVG;
}
function toggleTheme() {
  const html = document.documentElement;
  const next = html.getAttribute("data-theme") === "dark" ? "light" : "dark";
  html.setAttribute("data-theme", next);
  localStorage.setItem("ketonet_theme", next);
  document.getElementById("themeBtn").innerHTML = next === "dark" ? SUN_SVG : MOON_SVG;
}

// Uniform 3-Slot Vault Modal
function updateSlotBadge(idx) {
  const keyVal = document.getElementById(`slotKey${idx}`).value.trim();
  const badge = document.getElementById(`slotProv${idx}`);
  if (!keyVal) {
    badge.className = "pill";
    badge.textContent = idx === 0 ? "Vuoto" : `Eredita #${idx}`;
  } else {
    const prov = detectProviderFromKey(keyVal);
    badge.className = "pill ok";
    badge.textContent = providerDisplayName(prov);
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
  const dsBadge = document.getElementById("dsBadge");
  const stDs = document.getElementById("stDataset");
  if (kb.foods.length > 0) {
    dsBadge.className = "pill ok";
    dsBadge.textContent = "Attivo";
    stDs.className = "field-msg ok";
    stDs.textContent = `Decifrato in RAM: ${kb.foods.length} alimenti BDA · ${kb.recipes.length} ricette.`;
  } else {
    dsBadge.className = "pill err";
    dsBadge.textContent = "Bloccato";
    stDs.className = "field-msg";
    stDs.textContent = "Inserisci la password per decifrare il catalogo BDA in RAM.";
  }

  for (let i = 0; i < 3; i++) {
    const s = vault.slots[i] || { key: "", model: "" };
    document.getElementById(`slotKey${i}`).value = s.key || "";
    populateModelSelect(i, s.model ? [s.model] : [], s.model || "");
    updateSlotBadge(i);
    const st = document.getElementById(`slotSt${i}`);
    st.className = "field-msg";
    st.textContent = s.key ? "Chiave salvata localmente." : "";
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
  const dsBadge = document.getElementById("dsBadge");
  if (!pwd) {
    if (!silent) { st.className = "field-msg err"; st.textContent = "Inserisci la password del dataset."; }
    return false;
  }
  st.className = "field-msg";
  st.textContent = "Decifratura AES-256-GCM in corso...";
  try {
    const res = await kb.loadEncryptedVault(pwd);
    dsBadge.className = "pill ok";
    dsBadge.textContent = "Attivo";
    st.className = "field-msg ok";
    st.textContent = `Decifrato in RAM: ${res.foods} alimenti BDA · ${res.recipes} ricette.`;
    vault = saveVault({ ...vault, datasetPassword: pwd });
    updateUIState();
    return true;
  } catch (e) {
    dsBadge.className = "pill err";
    dsBadge.textContent = "Errore";
    st.className = "field-msg err";
    st.textContent = `${e.message || e}`;
    return false;
  }
}

async function verifySlot(idx) {
  const key = document.getElementById(`slotKey${idx}`).value.trim();
  const st = document.getElementById(`slotSt${idx}`);
  if (!key) {
    st.className = "field-msg err";
    st.textContent = "Incolla prima una chiave API.";
    return;
  }
  const prov = detectProviderFromKey(key);
  updateSlotBadge(idx);
  st.className = "field-msg";
  st.textContent = `Verifica connessione su ${providerDisplayName(prov)}...`;
  try {
    const models = await listProviderModels(prov, key);
    const curSel = document.getElementById(`slotModel${idx}`).value;
    populateModelSelect(idx, models, curSel);
    st.className = "field-msg ok";
    st.textContent = `Connesso (${models.length} modelli disponibili).`;
  } catch (e) {
    st.className = "field-msg err";
    st.textContent = `Errore ${providerDisplayName(prov)}: ${String(e.message || e).slice(0, 140)}`;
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
    ...vault,
    datasetPassword: pwd,
    persist: document.getElementById("vPersist").checked,
    slots,
  });
  updateUIState();
  closeVaultModal();
}

function wipeVaultFromUi() {
  vault = clearVault();
  document.getElementById("vDatasetPwd").value = "";
  for (let i = 0; i < 3; i++) {
    document.getElementById(`slotKey${i}`).value = "";
    populateModelSelect(i, [], "");
    updateSlotBadge(i);
    document.getElementById(`slotSt${i}`).textContent = "";
  }
  updateUIState();
}

// Local JSON loader inside modal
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
      st.className = "field-msg err";
      st.textContent = `Errore lettura ${file.name}: ${e.message}`;
      return;
    }
  }
  if (!rawFoods) {
    st.className = "field-msg err";
    st.textContent = "Seleziona almeno master_catalogo_alimenti.json.";
    return;
  }
  kb.loadFromObjects(rawFoods, rawRecipes, rawSetups, "Dataset Locale");
  st.className = "field-msg ok";
  st.textContent = `Caricati in RAM: ${kb.foods.length} alimenti BDA · ${kb.recipes.length} ricette.`;
  updateUIState();
}

// History Drawer & Export
function openHistoryDrawer() {
  const list = document.getElementById("histList");
  const runs = logs.filter(l => l.type === "compare").slice().reverse();
  if (!runs.length) {
    list.innerHTML = `<div class="field-msg">Nessuna prova registrata in questa sessione.</div>`;
  } else {
    list.innerHTML = runs.map(run => {
      const dt = new Date(run.ts * 1000).toLocaleString("it-IT", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
      const total = (run.results || []).length;
      const okCount = (run.results || []).filter(r => r.status === "OPTIMAL").length;
      return `
        <button class="hist-item" data-req="${esc(run.request_id)}" type="button">
          <div class="hist-q">${esc(run.query)}</div>
          <div class="hist-m mono">
            <span>${dt} · ${okCount}/${total} optimal</span>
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
          renderResults(found);
          closeHistoryDrawer();
        }
      });
    });
  }
  document.getElementById("historyDrawer").classList.add("open");
}
function closeHistoryDrawer() { document.getElementById("historyDrawer").classList.remove("open"); }
function clearHistory() {
  if (!confirm("Cancellare tutta la cronologia salvata nel browser?")) return;
  logs = [];
  persistLogs();
  updateUIState();
  openHistoryDrawer();
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
function exportJsonl() {
  if (!logs.length) { alert("Nessun test registrato."); return; }
  downloadFile("ketonet_benchmark_log.jsonl", logs.map(l => JSON.stringify(l)).join("\n") + "\n", "application/x-ndjson");
}
function exportCsv() {
  const runs = logs.filter(l => l.type === "compare");
  if (!runs.length) { alert("Nessun test registrato."); return; }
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
  downloadFile("ketonet_benchmark.csv", rows.join("\n"), "text/csv;charset=utf-8;");
}

// Run Query on Selected Engines Only
async function sendQuery() {
  const inp = document.getElementById("qIn");
  const q = inp.value.trim();
  if (!q) return;
  if (kb.foods.length === 0 || !hasAnyKey(vault)) {
    openVaultModal();
    return;
  }

  const enabled = [...vault.enabledEngines];
  const labels = ["Baseline v5 PRO", "BDA Clinico (Ver. A)", "Open-Domain (Ver. B)"];
  const activeLabels = labels.filter((_, i) => enabled[i]);
  const colsCls = `cols-${activeLabels.length}`;

  const btn = document.getElementById("sendBtn");
  btn.disabled = true;
  btn.textContent = "Elaborazione...";

  document.getElementById("stage").innerHTML = `
    <div class="summary-bar">
      <div class="summary-q">${esc(q)}</div>
      <div class="summary-meta mono">
        <span>${adulto ? "Adulto" : "Pediatrico"}</span>
        <span>Ratio ${ratio}:1</span>
        ${senzaLattosio ? "<span>Senza lattosio</span>" : ""}
      </div>
    </div>
    <div class="grid ${colsCls}">
      ${activeLabels.map(l => `
        <div class="skel">
          <div class="spinner"></div>
          <div style="font-weight:600;color:var(--text)">${esc(l)}</div>
          <div style="font-size:.75rem">NLU · HiGHS L1-MILP · Verifica Layer 3</div>
        </div>`).join("")}
    </div>`;

  try {
    const data = await hub.runSelected(q, adulto, ratio, senzaLattosio, vault, enabled);
    lastReqId = data.request_id;
    lastQuery = data.query;
    logs.push(data);
    persistLogs();
    renderResults(data);
  } catch (e) {
    document.getElementById("stage").innerHTML =
      `<div class="note-box err"><b>Errore:</b> ${esc(e.message || e)}</div>`;
  } finally {
    btn.disabled = false;
    updateUIState();
  }
}

function buildCopyText(r) {
  return [
    `${r.title} (${r.model})`,
    `Energia: ${r.macro.kcal}/${r.target.kcal} kcal | Ratio: ${r.macro.ratio}:1 | Proteine: ${r.macro.proteine_g}/${r.target.proteine}g | Carboidrati: ${r.macro.carboidrati_g}/${r.target.carboidrati}g`,
    "",
    "Ingredienti:",
    ...(r.ingredienti || []).map(i => `- ${i.nome}: ${i.quantita_g} g${i.milp_note || ""}`),
    "",
    r.procedure || "",
  ].join("\n");
}

function renderResults(data) {
  const results = data.results || [];
  const colsCls = `cols-${Math.max(1, Math.min(3, results.length))}`;
  const gigoRes = results.find(r => r.gigo);

  const summary = `
    <div class="summary-bar">
      <div class="summary-q">${esc(data.query)}</div>
      <div class="summary-meta mono">
        <span>Tempo <b>${data.wall_latency_s}s</b></span>
        <span>Costo <b>$${data.total_cost_usd.toFixed(4)}</b></span>
        <span>${data.settings.adulto ? "Adulto" : "Pediatrico"} · ${data.settings.ratio}:1${data.settings.senza_lattosio ? " · Senza lattosio" : ""}</span>
        ${gigoRes ? `<span>ΔRatio GIGO <b>${gigoRes.gigo.delta_ratio >= 0 ? "+" : ""}${gigoRes.gigo.delta_ratio}</b></span>` : ""}
      </div>
    </div>`;

  const cardsHtml = results.map((r, idx) => {
    const costTxt = r.cost_usd > 0 ? `$${r.cost_usd.toFixed(4)}` : "$0";
    const stCls = r.status === "OPTIMAL" ? "ok" : (r.status === "BLOCKED_SAFE" || r.status === "SKIPPED" ? "warn" : "err");
    let body = "";

    if (r.status !== "OPTIMAL") {
      body = `<div class="note-box ${r.status === "ERROR" || r.status === "FAILED" ? "err" : "warn"}"><b>${esc(r.status)}</b> — ${esc(r.message)}</div>`;
    } else {
      const m = r.macro, t = r.target;
      const kcalPct = pctBar(m.kcal, t.kcal);
      const protPct = pctBar(m.proteine_g, t.proteine);
      const carbPct = pctBar(m.carboidrati_g, t.carboidrati);
      const ratioOk = Math.abs(m.ratio - t.ratio) <= 0.08;

      const notesHtml = (r.notes || []).map(n => `<div class="note-box">${esc(n)}</div>`).join("");
      const discHtml = r.disclaimer ? `<div class="note-box warn">${esc(r.disclaimer)}</div>` : "";

      const ingsHtml = (r.ingredienti || []).map(i => {
        const meta = r.engine === "col_open_gigo" && i.est_100g
          ? `<div class="ing-meta mono">Stima/100g · L ${i.est_100g.L} · P ${i.est_100g.P} · C ${i.est_100g.C}</div>`
          : (i.id ? `<div class="ing-meta mono">${esc(i.id)}${i.milp_note ? " · " + esc(i.milp_note.trim()) : ""}</div>` : "");
        return `<li class="ing-row"><div><div class="ing-name">${esc(i.nome)}</div>${meta}</div><span class="ing-g mono">${i.quantita_g} g</span></li>`;
      }).join("");

      let gigoHtml = "";
      if (r.gigo) {
        const g = r.gigo;
        const dSign = g.delta_ratio >= 0 ? "+" : "";
        const rows = (g.details || []).map(d => !d.bda_nome
          ? `<div class="gigo-item"><b>${esc(d.ai_nome)}</b> — nessun match BDA</div>`
          : `<div class="gigo-item"><b>${esc(d.ai_nome)}</b> ≈ ${esc(d.bda_nome)} <span class="mono">[${esc(d.bda_id)}]</span><br><span class="mono">AI ${d.ai_100g.L}/${d.ai_100g.P}/${d.ai_100g.C} · BDA ${d.bda_100g.L}/${d.bda_100g.P}/${d.bda_100g.C}</span></div>`
        ).join("");
        gigoHtml = `
          <div class="gigo-panel">
            <div class="gigo-top"><span>Audit GIGO vs BDA</span><span class="mono">${esc(g.matched)}</span></div>
            <div class="gigo-nums mono">Ratio: AI ${g.ai_ratio}:1 → BDA ${g.bda_ratio}:1 (${dSign}${g.delta_ratio}) · Prot ${g.ai_prot}g → ${g.bda_prot}g</div>
            <details><summary>Dettaglio ingredienti (${(g.details || []).length})</summary><div class="gigo-list">${rows}</div></details>
          </div>`;
      }

      body = `
        ${discHtml}${notesHtml}
        <div class="macro-strip">
          <div>
            <div class="mcell-lbl">Kcal</div>
            <div class="mcell-val mono">${m.kcal}</div>
            <div class="mcell-tgt mono">/ ${t.kcal}</div>
            <div class="mbar"><div class="mbar-fill ${kcalPct >= 85 ? "" : "warn"}" style="width:${kcalPct}%"></div></div>
          </div>
          <div>
            <div class="mcell-lbl">Ratio</div>
            <div class="mcell-val mono">${m.ratio}:1</div>
            <div class="mcell-tgt mono">tgt ${t.ratio}:1</div>
            <div class="mbar"><div class="mbar-fill ${ratioOk ? "" : "warn"}" style="width:100%"></div></div>
          </div>
          <div>
            <div class="mcell-lbl">Proteine</div>
            <div class="mcell-val mono">${m.proteine_g}g</div>
            <div class="mcell-tgt mono">max ${t.proteine}g</div>
            <div class="mbar"><div class="mbar-fill ${m.proteine_g <= t.proteine + 0.05 ? "" : "warn"}" style="width:${protPct}%"></div></div>
          </div>
          <div>
            <div class="mcell-lbl">Carbo</div>
            <div class="mcell-val mono">${m.carboidrati_g}g</div>
            <div class="mcell-tgt mono">max ${t.carboidrati}g</div>
            <div class="mbar"><div class="mbar-fill ${m.carboidrati_g <= t.carboidrati + 0.25 ? "" : "warn"}" style="width:${carbPct}%"></div></div>
          </div>
        </div>
        <div>
          <div class="sec-lbl"><span>Ingredienti pesati</span><span class="mono">${esc(r.solver_backend || "L1-MILP")} · ${r.solver_ms} ms</span></div>
          <ul class="ing-list">${ingsHtml}</ul>
        </div>
        <div>
          <div class="sec-lbl"><span>Preparazione</span></div>
          <div class="proc-text">${esc(r.procedure)}</div>
        </div>
        <div class="meta-line mono">
          <span class="ok">L3: ${esc(r.layer3)}</span>
          <span>Tent. #${r.attempts}${r.fallback ? " (Fallback)" : ""}</span>
          ${r.originality ? `<span>${esc(r.originality)}</span>` : ""}
        </div>
        ${gigoHtml}`;
    }

    return `
      <article class="card">
        <div class="card-head">
          <div>
            <div class="card-title">${esc(r.title)}</div>
            <div class="card-sub mono">${esc(r.model)}</div>
          </div>
          <div class="card-stats">
            <span class="pill ${stCls}">${esc(r.status)}</span>
            <span class="card-timing mono">${r.latency_s}s · ${costTxt}</span>
          </div>
        </div>
        ${body}
        <div class="card-foot">
          <div class="vote-group">
            <button class="mini-btn vbtn" data-eng="${r.engine}" data-vote="best" type="button">Migliore</button>
            <button class="mini-btn vbtn" data-eng="${r.engine}" data-vote="up" type="button">Valida</button>
            <button class="mini-btn vbtn" data-eng="${r.engine}" data-vote="down" type="button">Critica</button>
          </div>
          ${r.status === "OPTIMAL" ? `<button class="mini-btn copy-btn" data-copy-idx="${idx}" type="button">Copia</button>` : ""}
        </div>
      </article>`;
  }).join("");

  document.getElementById("stage").innerHTML = `${summary}<div class="grid ${colsCls}">${cardsHtml}</div>`;

  document.querySelectorAll(".vbtn").forEach(btn => {
    btn.addEventListener("click", () => {
      btn.parentElement.querySelectorAll(".vbtn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      logs.push({ ts: Date.now() / 1000, type: "vote", request_id: lastReqId, query: lastQuery, engine: btn.dataset.eng, vote: btn.dataset.vote });
      persistLogs();
    });
  });
  document.querySelectorAll(".copy-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const r = results[Number(btn.dataset.copyIdx)];
      if (!r) return;
      try {
        await navigator.clipboard.writeText(buildCopyText(r));
        btn.textContent = "Copiato";
        setTimeout(() => { btn.textContent = "Copia"; }, 1400);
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
  mb.classList.add("recording");
  rec.onresult = e => { document.getElementById("qIn").value = e.results[0][0].transcript; };
  rec.onend = () => { mb.classList.remove("recording"); };
  rec.start();
}

function bindEvents() {
  document.getElementById("themeBtn").addEventListener("click", toggleTheme);
  document.getElementById("openVaultBtn").addEventListener("click", openVaultModal);
  document.getElementById("heroVaultBtn").addEventListener("click", openVaultModal);
  document.getElementById("closeVaultBtn").addEventListener("click", closeVaultModal);
  document.getElementById("saveVaultBtn").addEventListener("click", saveVaultFromUi);
  document.getElementById("clearVaultBtn").addEventListener("click", wipeVaultFromUi);
  document.getElementById("unlockDatasetBtn").addEventListener("click", () => unlockDatasetFromUi(false));
  document.getElementById("localJsonInput").addEventListener("change", e => handleLocalJsonFiles(e.target.files));

  for (let i = 0; i < 3; i++) {
    document.getElementById(`engTog${i}`).addEventListener("click", () => toggleEngine(i));
    document.getElementById(`slotKey${i}`).addEventListener("input", () => updateSlotBadge(i));
    document.getElementById(`slotTest${i}`).addEventListener("click", () => verifySlot(i));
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

  document.querySelectorAll(".ex-btn").forEach(ch => {
    ch.addEventListener("click", () => {
      document.getElementById("qIn").value = ch.dataset.q;
      sendQuery();
    });
  });

  document.getElementById("sendBtn").addEventListener("click", sendQuery);
  document.getElementById("qIn").addEventListener("keydown", e => { if (e.key === "Enter") sendQuery(); });
  document.getElementById("micBtn").addEventListener("click", startMic);

  document.getElementById("vaultModal").addEventListener("click", e => { if (e.target.id === "vaultModal") closeVaultModal(); });
  document.getElementById("historyDrawer").addEventListener("click", e => { if (e.target.id === "historyDrawer") closeHistoryDrawer(); });
}

async function bootstrap() {
  try {
    initTheme();
    bindEvents();
    updateUIState();
  } catch (e) {
    console.error("Init UI error:", e);
  }
  if (vault.datasetPassword) {
    try { await kb.loadEncryptedVault(vault.datasetPassword); }
    catch (e) { console.warn("Auto-sblocco dataset non riuscito:", e.message); }
  } else {
    try { await kb.loadDefaultFromRepo(); } catch {}
  }
  updateUIState();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
