/**
 * Ketonet AI — Main Frontend Controller (GitHub Pages 100% Static Edition)
 */

import { ClinicalKnowledgeBase } from "./kb.js";
import { ThreeWayHub } from "./engines.js";
import { loadVault, saveVault, clearVault, hasAnyKey, getActiveProviders } from "./vault.js";
import { listProviderModels } from "./llm.js";

const LOG_STORAGE_KEY = "ketonet_3way_logs_v1";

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
  try {
    return JSON.parse(localStorage.getItem(LOG_STORAGE_KEY) || "[]");
  } catch { return []; }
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
    txt.textContent = `Pronto: ${active.join(" + ")} · ${kb.foods.length} BDA`;
    document.getElementById("openVaultBtn").classList.remove("highlight");
  } else if (!unlocked) {
    dot.className = "dot offline";
    txt.textContent = `Dataset bloccato (AES-256)`;
    document.getElementById("openVaultBtn").classList.add("highlight");
  } else {
    dot.className = "dot warn";
    txt.textContent = `Inserisci API Key · ${kb.foods.length} BDA`;
    document.getElementById("openVaultBtn").classList.add("highlight");
  }
  const runs = logs.filter(l => l.type === "compare");
  const spend = runs.reduce((s, r) => s + (r.total_cost_usd || 0), 0);
  document.getElementById("spendBox").textContent = `$${spend.toFixed(4)} · ${runs.length} run`;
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

// Vault Modal
function openVaultModal() {
  document.getElementById("vDatasetPwd").value = vault.datasetPassword || "";
  const stDs = document.getElementById("stDataset");
  if (kb.foods.length > 0) {
    stDs.className = "vault-status ok";
    stDs.textContent = `✓ Dataset sbloccato in RAM: ${kb.foods.length} alimenti BDA · ${kb.recipes.length} ricette.`;
  }
  document.getElementById("vGroqKey").value = vault.groqKey || "";
  document.getElementById("vGroqModel").value = vault.groqModel || "";
  document.getElementById("vAnthropicKey").value = vault.anthropicKey || "";
  document.getElementById("vAnthropicPreset").value = vault.anthropicPreset || "sonnet_smart";
  document.getElementById("vOpenaiKey").value = vault.openaiKey || "";
  document.getElementById("vOpenaiModel").value = vault.openaiModel || "gpt-4o-mini";
  document.getElementById("vFrontierProvider").value = vault.frontierProvider || "anthropic";
  document.getElementById("vPersist").checked = Boolean(vault.persist);
  document.getElementById("vSingleMode").checked = Boolean(vault.singleProviderMode);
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

async function saveVaultFromUi() {
  const pwd = document.getElementById("vDatasetPwd").value.trim();
  if (kb.foods.length === 0 && pwd) {
    const ok = await unlockDatasetFromUi(false);
    if (!ok) return;
  }
  vault = saveVault({
    datasetPassword: pwd,
    groqKey: document.getElementById("vGroqKey").value,
    groqModel: document.getElementById("vGroqModel").value.trim(),
    anthropicKey: document.getElementById("vAnthropicKey").value,
    anthropicPreset: document.getElementById("vAnthropicPreset").value,
    openaiKey: document.getElementById("vOpenaiKey").value,
    openaiModel: document.getElementById("vOpenaiModel").value.trim() || "gpt-4o-mini",
    frontierProvider: document.getElementById("vFrontierProvider").value,
    persist: document.getElementById("vPersist").checked,
    singleProviderMode: document.getElementById("vSingleMode").checked,
  });
  syncQuickFrontierSelect();
  updateTopBadges();
  closeVaultModal();
}
function wipeVaultFromUi() {
  vault = clearVault();
  document.getElementById("vDatasetPwd").value = "";
  document.getElementById("vGroqKey").value = "";
  document.getElementById("vAnthropicKey").value = "";
  document.getElementById("vOpenaiKey").value = "";
  for (const id of ["stGroq", "stAnthropic", "stOpenai"]) {
    const el = document.getElementById(id);
    el.className = "vault-status";
    el.textContent = "Chiave rimossa.";
  }
  updateTopBadges();
}

async function testKey(provider) {
  const map = {
    groq: { inId: "vGroqKey", stId: "stGroq" },
    anthropic: { inId: "vAnthropicKey", stId: "stAnthropic" },
    openai: { inId: "vOpenaiKey", stId: "stOpenai" },
  };
  const key = document.getElementById(map[provider].inId).value.trim();
  const st = document.getElementById(map[provider].stId);
  if (!key) {
    st.className = "vault-status err";
    st.textContent = "Inserisci prima una chiave API.";
    return;
  }
  st.className = "vault-status";
  st.textContent = "Verifica connessione in corso...";
  try {
    const models = await listProviderModels(provider, key);
    st.className = "vault-status ok";
    st.textContent = `✓ Connesso (${models.length} modelli attivi: ${models.slice(0, 3).join(", ")})`;
  } catch (e) {
    st.className = "vault-status err";
    st.textContent = `✕ Errore: ${String(e.message || e).slice(0, 140)}`;
  }
}

function syncQuickFrontierSelect() {
  const sel = document.getElementById("presetSel");
  if (vault.frontierProvider === "openai") {
    sel.value = `openai:${vault.openaiModel || "gpt-4o-mini"}`;
  } else {
    sel.value = `anthropic:${vault.anthropicPreset || "sonnet_smart"}`;
  }
}

function onQuickPresetChange(val) {
  const [prov, sub] = val.split(":");
  vault.frontierProvider = prov;
  if (prov === "anthropic") vault.anthropicPreset = sub;
  else if (prov === "openai") vault.openaiModel = sub;
  vault = saveVault(vault);
}

// Local Dataset Upload Modal (lets Prof/Author load full 2,644 JSONs in browser RAM without committing to public GitHub)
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
    st.textContent = "Seleziona almeno master_catalogo_alimenti.json (puoi selezionare insieme anche ricettario e profili).";
    return;
  }
  kb.loadFromObjects(rawFoods, rawRecipes, rawSetups, "Dataset Locale Caricato");
  st.className = "vault-status ok";
  st.textContent = `✓ Caricati in memoria locale: ${kb.foods.length} alimenti BDA e ${kb.recipes.length} ricette storiche!`;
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
  const txt = logs.map(l => JSON.stringify(l)).join("\n") + "\n";
  downloadFile("compare_3way_log.jsonl", txt, "application/x-ndjson");
}
function exportCsv() {
  const runs = logs.filter(l => l.type === "compare");
  if (!runs.length) { alert("Nessun test eseguito ancora."); return; }
  const votesMap = new Map();
  for (const v of logs.filter(l => l.type === "vote")) {
    votesMap.set(`${v.request_id}:${v.engine}`, v.vote);
  }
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

// Run Query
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
    <div class="query-banner">
      <div class="q-txt">Elaborazione parallela nel browser: "${esc(q)}"</div>
      <div class="q-meta"><span>${adulto ? "Adulto" : "Pediatrico"}</span><span>Ratio ${ratio}:1</span>${senzaLattosio ? "<span>Senza Lattosio</span>" : ""}</div>
    </div>
    <div class="grid">
      <div class="skel"><b>1. Baseline Open-Weight (v5 PRO)</b><span>NLU → RAG BDA → HiGHS L1-MILP → Layer 3</span></div>
      <div class="skel"><b>2. Frontier Ver. A (GLUT-1 su BDA)</b><span>Ragionamento clinico GLUT-1 su catalogo certificato</span></div>
      <div class="skel"><b>3. Frontier Ver. B (Open-Domain)</b><span>Scelta libera + HiGHS + Audit GIGO vs BDA</span></div>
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

function renderCards(data) {
  const banner = `
    <div class="query-banner">
      <div class="q-txt">“${esc(data.query)}”</div>
      <div class="q-meta mono">
        <span>Wall: ${data.wall_latency_s}s</span>
        <span>Costo run: $${data.total_cost_usd.toFixed(4)}</span>
        <span>${data.settings.adulto ? "Adulto" : "Pediatrico"} · ${data.settings.ratio}:1${data.settings.senza_lattosio ? " · Senza Lattosio" : ""}</span>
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
        const meta = r.engine === "paid_open" && i.est_100g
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
        <div><div class="sec-lbl">Ingredienti certificati (${esc(r.solver_backend || "L1-MILP")} · ${r.solver_ms} ms)</div><ul class="ing-list">${ingsHtml}</ul></div>
        <div><div class="sec-lbl">Procedimento culinario verificato</div><div class="proc-box">${esc(r.procedure)}</div></div>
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
          <div><div class="card-title">${esc(r.title)}</div><div class="card-sub">${esc(r.subtitle || "")} · <span class="mono">${esc(r.model)}</span></div></div>
          <div class="metrics-top mono"><span class="badge ${stCls}">${esc(r.status)}</span><span class="badge">⏱ ${r.latency_s}s</span><span class="badge warn">${costTxt}</span></div>
        </div>
        ${body}
        <div class="votes">
          <button class="vbtn" data-eng="${r.engine}" data-vote="best">🏆 Migliore</button>
          <button class="vbtn" data-eng="${r.engine}" data-vote="up">👍 Valida</button>
          <button class="vbtn" data-eng="${r.engine}" data-vote="down">👎 Critica</button>
        </div>
      </article>`;
  }).join("");

  document.getElementById("stage").innerHTML = `${banner}<div class="grid">${html}</div>`;
  document.querySelectorAll(".vbtn").forEach(btn => {
    btn.addEventListener("click", () => {
      btn.parentElement.querySelectorAll(".vbtn").forEach(b => b.classList.remove("voted"));
      btn.classList.add("voted");
      logs.push({ ts: Date.now() / 1000, type: "vote", request_id: lastReqId, query: lastQuery, engine: btn.dataset.eng, vote: btn.dataset.vote });
      persistLogs();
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

// Bindings & Bootstrap
async function bootstrap() {
  initTheme();
  if (vault.datasetPassword) {
    try {
      await kb.loadEncryptedVault(vault.datasetPassword);
    } catch (e) {
      console.warn("Auto-sblocco dataset non riuscito:", e.message);
    }
  } else {
    try { await kb.loadDefaultFromRepo(); } catch {}
  }
  syncQuickFrontierSelect();
  updateTopBadges();

  document.getElementById("themeBtn").addEventListener("click", toggleTheme);
  document.getElementById("openVaultBtn").addEventListener("click", openVaultModal);
  document.getElementById("heroVaultBtn").addEventListener("click", openVaultModal);
  document.getElementById("closeVaultBtn").addEventListener("click", closeVaultModal);
  document.getElementById("saveVaultBtn").addEventListener("click", saveVaultFromUi);
  document.getElementById("clearVaultBtn").addEventListener("click", wipeVaultFromUi);
  document.getElementById("unlockDatasetBtn").addEventListener("click", () => unlockDatasetFromUi(false));
  document.getElementById("testGroqBtn").addEventListener("click", () => testKey("groq"));
  document.getElementById("testAnthropicBtn").addEventListener("click", () => testKey("anthropic"));
  document.getElementById("testOpenaiBtn").addEventListener("click", () => testKey("openai"));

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
  document.getElementById("presetSel").addEventListener("change", e => onQuickPresetChange(e.target.value));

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

  // Close modals on backdrop click
  document.getElementById("vaultModal").addEventListener("click", e => { if (e.target.id === "vaultModal") closeVaultModal(); });
  document.getElementById("dataModal").addEventListener("click", e => { if (e.target.id === "dataModal") closeDataModal(); });
}

bootstrap();
