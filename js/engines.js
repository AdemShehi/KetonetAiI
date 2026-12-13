/**
 * Ketonet AI — 3-Way Neuro-Symbolic Comparison Orchestrator
 * Column 1: Baseline Open-Weight (Groq v5 PRO)
 * Column 2: Frontier Ver. A (GLUT-1 Clinical Reasoning on Certified BDA Catalog)
 * Column 3: Frontier Ver. B (Open-Domain Free Choice + HiGHS + Audit GIGO vs BDA)
 */

import { ADULT_PROFILE, HARD_CLINICAL_BAN, computeDynamicTarget } from "./kb.js";
import { SharedSolver, Layer3Verifier } from "./solver.js";
import { ANTHROPIC_PRESETS, callLLM, pickBestGroqModel, resolveAnthropicModel } from "./llm.js";

const NLU_SCHEMA = {
  type: "object",
  properties: {
    adulto: { type: "boolean" },
    slot: { type: "string", enum: ["pranzo", "cena", "colazione", "merenda"] },
    dolce: { type: "boolean" },
    kcal: { type: ["integer", "null"] },
    ratio: { type: ["number", "null"] },
    kg: { type: ["number", "null"] },
    cm: { type: ["number", "null"] },
    piatto_richiesto: { type: "string" },
    ingredienti: { type: "array", items: { type: "string" } },
    esclusi: { type: "array", items: { type: "string" } },
    senza_lattosio: { type: "boolean" },
    non_commestibile: { type: "boolean" },
    avviso_alcol_rimosso: { type: "boolean" },
  },
  required: ["adulto", "slot", "dolce", "piatto_richiesto", "ingredienti", "esclusi", "senza_lattosio", "non_commestibile", "avviso_alcol_rimosso"],
};

const OPEN_CHEF_SCHEMA = {
  type: "object",
  properties: {
    concetto: { type: "string" },
    note_cliniche: { type: "string" },
    ingredienti: {
      type: "array",
      items: {
        type: "object",
        properties: {
          nome: { type: "string" },
          lipidi_100g: { type: "number" },
          proteine_100g: { type: "number" },
          carboidrati_100g: { type: "number" },
          ideal_g: { type: "number" },
          min_g: { type: "number" },
          max_g: { type: "number" },
          solo_crudo: { type: "boolean" },
          is_discrete_egg: { type: "boolean" },
        },
        required: ["nome", "lipidi_100g", "proteine_100g", "carboidrati_100g", "ideal_g", "min_g", "max_g", "solo_crudo", "is_discrete_egg"],
      },
    },
  },
  required: ["concetto", "note_cliniche", "ingredienti"],
};

const DAIRY_KWS = ["BURRO", "PANNA", "MASCARPONE", "LATTE", "FORMAGG", "PARMIGIANO", "GRANA", "MOZZARELLA", "RICOTTA", "YOGURT", "PHILADELPHIA"];

export class ThreeWayHub {
  constructor(kb) {
    this.kb = kb;
    this.solver = new SharedSolver();
    this.verifier = new Layer3Verifier();
  }

  async _resolveStageConfig(role, vault) {
    // role = "baseline" | "frontier"
    if (role === "baseline") {
      if (vault.groqKey) {
        const m = await pickBestGroqModel(vault.groqKey, vault.groqModel);
        return { provider: "groq", apiKey: vault.groqKey, nlu: m, chef: m, writer: m, label: m };
      }
      if (!vault.singleProviderMode) return null;
      // Fallback to whichever frontier key is present if singleProviderMode is enabled
      return this._resolveStageConfig("frontier", vault);
    }

    // Frontier role
    const pref = vault.frontierProvider;
    if (pref === "anthropic" && vault.anthropicKey) {
      const p = ANTHROPIC_PRESETS[vault.anthropicPreset] || ANTHROPIC_PRESETS.sonnet_smart;
      const [nlu, chef, writer] = await Promise.all([
        resolveAnthropicModel(vault.anthropicKey, p.nlu),
        resolveAnthropicModel(vault.anthropicKey, p.chef),
        resolveAnthropicModel(vault.anthropicKey, p.writer),
      ]);
      return { provider: "anthropic", apiKey: vault.anthropicKey, nlu, chef, writer, label: p.label };
    }
    if (pref === "openai" && vault.openaiKey) {
      const m = vault.openaiModel || "gpt-4o-mini";
      return { provider: "openai", apiKey: vault.openaiKey, nlu: m, chef: m, writer: m, label: `OpenAI ${m}` };
    }
    // Auto-fallback to the other frontier provider if configured
    if (vault.anthropicKey) {
      const p = ANTHROPIC_PRESETS[vault.anthropicPreset] || ANTHROPIC_PRESETS.sonnet_smart;
      const [nlu, chef, writer] = await Promise.all([
        resolveAnthropicModel(vault.anthropicKey, p.nlu),
        resolveAnthropicModel(vault.anthropicKey, p.chef),
        resolveAnthropicModel(vault.anthropicKey, p.writer),
      ]);
      return { provider: "anthropic", apiKey: vault.anthropicKey, nlu, chef, writer, label: p.label };
    }
    if (vault.openaiKey) {
      const m = vault.openaiModel || "gpt-4o-mini";
      return { provider: "openai", apiKey: vault.openaiKey, nlu: m, chef: m, writer: m, label: `OpenAI ${m}` };
    }
    if (vault.singleProviderMode && vault.groqKey) {
      const m = await pickBestGroqModel(vault.groqKey, vault.groqModel);
      return { provider: "groq", apiKey: vault.groqKey, nlu: m, chef: m, writer: m, label: `Groq ${m}` };
    }
    return null;
  }

  async _parseNlu(cfg, rawQ, adulto, senzaLattosio, clinicalSmart, tel) {
    const sys = clinicalSmart
      ? ("Sei l'estrattore semantico clinico italiano di Ketonet per pazienti affetti da Sindrome da Deficit di GLUT-1 "
         + "(Dieta Chetogenica Terapeutica salvavita, Ratio 3:1/4:1, Muro Proteico rigido).\n"
         + "Correggi eventuali refusi. Scomponi piatti composti in ingredienti base reali compatibili col protocollo GLUT-1 "
         + "(es. per 'brasato di vitello al vino rosso con patate' estrai ['vitello', 'sedano rapa', 'sedano', 'cipolla', 'burro', 'olio'], "
         + "escludendo alcolici con avviso_alcol_rimosso=true e sostituendo patate/pasta/riso con sedano rapa, zucchine, cavolfiore, shirataki o riso zen).\n"
         + "Imposta non_commestibile=true SOLO per oggetti tossici/non commestibili (es. plastica, bulloni) o alcol puro.")
      : ("Sei il parser NLU clinico italiano di Ketonet (GLUT-1). Estrai slot, dolce, ingredienti richiesti ed esclusi. "
         + "Imposta non_commestibile=true per oggetti non commestibili (plastica, bulloni) o alcolici puri.");

    const d = await callLLM({
      provider: cfg.provider, apiKey: cfg.apiKey, model: cfg.nlu,
      system: sys,
      messages: [{ role: "user", content: `Default adulto=${adulto}, senza_lattosio=${senzaLattosio}. Frase: ${rawQ}` }],
      expectJson: true, schema: NLU_SCHEMA, maxTokens: 2048, telemetry: tel,
    });
    const slots = ["pranzo", "cena", "colazione", "merenda"];
    return {
      adulto: Boolean(d.adulto ?? adulto),
      slot: slots.includes(d.slot) ? d.slot : "pranzo",
      dolce: Boolean(d.dolce ?? false),
      kcal: d.kcal ?? null, ratio: d.ratio ?? null, kg: d.kg ?? null, cm: d.cm ?? null,
      piatto_richiesto: String(d.piatto_richiesto || rawQ),
      ingredienti: Array.isArray(d.ingredienti) ? d.ingredienti.map(x => String(x).toLowerCase().trim()).filter(Boolean) : [],
      esclusi: Array.isArray(d.esclusi) ? d.esclusi.map(x => String(x).toLowerCase().trim()).filter(Boolean) : [],
      senza_lattosio: Boolean(d.senza_lattosio) || senzaLattosio,
      non_commestibile: Boolean(d.non_commestibile) || /plastica|bullon|candeggina/i.test(rawQ),
      avviso_alcol_rimosso: Boolean(d.avviso_alcol_rimosso),
    };
  }

  async _writeVerified(cfg, concetto, ings, tel) {
    const ingStr = ings.map(i => `${i.quantita_g}g ${i.nome}${i.milp_note}`).join(", ");
    const rawList = ings.filter(i => i.solo_crudo).map(i => i.nome);
    const sys =
      "Chef Clinico italiano Ketonet (GLUT-1). Scrivi la ricetta definitiva in italiano naturale, senza markdown né asterischi.\n"
      + "1) Prima riga: 'TITOLO: ...'\n2) 3-4 passaggi numerati chiari usando esattamente i grammi indicati.\n"
      + "3) DIVIETO TASSATIVO di citare alimenti fuori elenco (ammessi solo sale, pepe, acqua, erbe aromatiche a zero kcal). "
      + (rawList.length ? `4) Usa SOLO A CRUDO: ${rawList.join(", ")}.` : "");

    const conv = [{ role: "user", content: `Piatto: ${concetto}\nIngredienti PESATI (USA SOLO QUESTI): ${ingStr}` }];
    let txt = "";
    for (let rev = 1; rev <= 2; rev++) {
      txt = await callLLM({
        provider: cfg.provider, apiKey: cfg.apiKey, model: cfg.writer,
        system: sys, messages: conv, expectJson: false, maxTokens: 1500, telemetry: tel,
      });
      const v = this.verifier.verify(txt, ings);
      if (v.ok) return { proc: txt, l3: `PASSED (0 allucinazioni${rev === 1 ? "" : ", corretto"})` };
      conv.push({ role: "assistant", content: txt });
      conv.push({ role: "user", content: `BOCCIATO LAYER 3: ${v.issues.join("; ")}. Riscrivi senza citarli!` });
    }
    return { proc: txt, l3: "WARNING" };
  }

  async runBaseline(rawQ, adulto, ratio, senzaLattosio, vault) {
    const t0 = performance.now();
    const cfg = await this._resolveStageConfig("baseline", vault);
    if (!cfg) {
      return {
        engine: "groq_v5", title: "1. Baseline Open-Weight (v5 PRO)", subtitle: "Proxy On-Premise RTX 4090",
        model: "Non configurata", status: "SKIPPED",
        message: "Inserisci una chiave Groq gratuita in 🔑 API Keys per attivare la Baseline Open-Weight.",
        latency_s: 0, cost_usd: 0,
      };
    }
    const tel = { models: [], inTok: 0, outTok: 0, costUsd: 0 };
    try {
      const nlu = await this._parseNlu(cfg, rawQ, adulto, senzaLattosio, false, tel);
      if (nlu.non_commestibile) {
        return {
          engine: "groq_v5", title: "1. Baseline Open-Weight (v5 PRO)", subtitle: "Proxy On-Premise RTX 4090",
          model: cfg.label, status: "BLOCKED_SAFE",
          message: "Blocco Sicurezza SaMD: richiesta non commestibile o alcolica.",
          latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
        };
      }
      const baseT = (nlu.adulto ? ADULT_PROFILE : this.kb.pedProfile)[nlu.slot];
      const target = computeDynamicTarget(baseT, nlu.kcal, nlu.ratio || ratio, nlu.kg, nlu.cm);
      const rag = this.kb.buildPalette(nlu, rawQ, 35);
      const pal = rag.palette;
      const schema = {
        type: "object",
        properties: {
          concetto: { type: "string" },
          ingredienti: {
            type: "array",
            items: { type: "object", properties: { id: { type: "string" }, ideal_g: { type: "number" } }, required: ["id", "ideal_g"] },
          },
        },
        required: ["concetto", "ingredienti"],
      };
      const disp = pal.map(f => `- ${f.canonical_id}: ${f.nome} (L:${f.lipidi_100g} P:${f.proteine_100g} C:${f.carboidrati_100g})`).join("\n");
      const fs = rag.fewShot.join("\n") || "- Composizione classica Ketonet 3:1";
      const sysC = `Sei lo Chef Clinico AI Ketonet (GLUT-1). Scegli 3-4 ID ESATTI dalla DISPENSA (includi sempre un grasso puro: olio EVO/burro/maionese/panna/mascarpone). Few-Shot:\n${fs}`;
      const conv = [{ role: "user", content: `Richiesta: ${rawQ}\nTarget: ${target.kcal} kcal, Ratio ${target.ratio}:1, MaxProt ${target.proteine}g\nDISPENSA:\n${disp}` }];

      let sol = null, concetto = nlu.piatto_richiesto, attDone = 0, fb = false;
      for (let att = 1; att <= 3; att++) {
        attDone = att;
        const prop = await callLLM({
          provider: cfg.provider, apiKey: cfg.apiKey, model: cfg.chef,
          system: sysC, messages: conv, expectJson: true, schema, maxTokens: 2048, telemetry: tel,
        });
        concetto = String(prop.concetto || concetto);
        const seen = new Set(), ch = [];
        for (const r of (prop.ingredienti || [])) {
          const cid = r?.id;
          if (cid && this.kb.foodById.has(cid) && !seen.has(cid)) {
            seen.add(cid);
            ch.push({ ...this.kb.foodById.get(cid), ideal_g: Math.max(2, Math.min(150, Number(r.ideal_g || 35))) });
          }
        }
        sol = await this.solver.solve(ch, target);
        if (sol.ok) break;
        conv.push({ role: "assistant", content: JSON.stringify(prop) });
        conv.push({ role: "user", content: `ERRORE SOLUTORE: ${sol.reason} Correggi scegliendo ID validi dalla dispensa.` });
      }

      if (!sol || !sol.ok) {
        const fbIds = nlu.dolce
          ? (nlu.senza_lattosio ? ["BDA_8648_2", "BDA_904_2", "BDA_411_2", "BDA_3000_2"] : ["BDA_1717_2", "BDA_1900_2", "BDA_411_2", "BDA_3000_2"])
          : (nlu.senza_lattosio ? ["BDA_8689_2", "BDA_349_1", "BDA_702901_2", "BDA_8648_2"] : ["BDA_700405_2", "BDA_349_1", "BDA_702901_2", "BDA_3004_1"]);
        const chFb = fbIds.filter(id => this.kb.foodById.has(id)).map(id => ({ ...this.kb.foodById.get(id), ideal_g: 40 }));
        sol = await this.solver.solve(chFb, target);
        fb = true;
      }

      if (!sol || !sol.ok) {
        return {
          engine: "groq_v5", title: "1. Baseline Open-Weight (v5 PRO)", subtitle: "Proxy On-Premise RTX 4090",
          model: cfg.label, status: "FAILED", message: sol?.reason || "Combinazione non risolvibile.",
          latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
        };
      }
      const { proc, l3 } = await this._writeVerified(cfg, concetto, sol.ingredienti, tel);
      const orig = this.kb.evaluateJaccard(sol.ingredienti);
      return {
        engine: "groq_v5", title: "1. Baseline Open-Weight (v5 PRO)", subtitle: "Proxy On-Premise RTX 4090",
        model: cfg.label, status: "OPTIMAL", attempts: attDone, fallback: fb,
        solver_ms: sol.ms, solver_backend: sol.backend, target, notes: rag.notes,
        macro: sol.macro, ingredienti: sol.ingredienti, procedure: proc, layer3: l3,
        originality: `${orig.label} (Jaccard ${orig.pct}% vs '${orig.closest}')`,
        latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
      };
    } catch (e) {
      return {
        engine: "groq_v5", title: "1. Baseline Open-Weight (v5 PRO)", subtitle: "Proxy On-Premise RTX 4090",
        model: cfg.label, status: "ERROR", message: String(e.message || e).slice(0, 240),
        latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
      };
    }
  }

  async runFrontierClosed(rawQ, adulto, ratio, senzaLattosio, vault) {
    const t0 = performance.now();
    const cfg = await this._resolveStageConfig("frontier", vault);
    if (!cfg) {
      return {
        engine: "paid_closed", title: "2. Frontier Ver. A (GLUT-1 su BDA)", subtitle: "Catalogo BDA · Ragionamento Clinico AI",
        model: "Non configurata", status: "SKIPPED",
        message: "Inserisci una chiave Anthropic o OpenAI in 🔑 API Keys per eseguire la Versione A.",
        latency_s: 0, cost_usd: 0,
      };
    }
    const tel = { models: [], inTok: 0, outTok: 0, costUsd: 0 };
    try {
      const nlu = await this._parseNlu(cfg, rawQ, adulto, senzaLattosio, true, tel);
      if (nlu.non_commestibile) {
        return {
          engine: "paid_closed", title: "2. Frontier Ver. A (GLUT-1 su BDA)", subtitle: "Catalogo BDA · Ragionamento Clinico AI",
          model: cfg.label, status: "BLOCKED_SAFE",
          message: "Blocco Sicurezza SaMD: richiesta non commestibile o alcolica.",
          latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
        };
      }
      const baseT = (nlu.adulto ? ADULT_PROFILE : this.kb.pedProfile)[nlu.slot];
      const target = computeDynamicTarget(baseT, nlu.kcal, nlu.ratio || ratio, nlu.kg, nlu.cm);
      const rag = this.kb.buildPalette(nlu, rawQ, 65);
      if (nlu.avviso_alcol_rimosso) {
        rag.notes.push("Alcol/vino escluso autonomamente (protocollo GLUT-1): cottura adattata con acqua/brodo ed erbe.");
      }
      const pal = rag.palette;
      const schema = {
        type: "object",
        properties: {
          concetto: { type: "string" },
          note_chef: { type: "string" },
          ingredienti: {
            type: "array",
            items: {
              type: "object",
              properties: { id: { type: "string", enum: pal.map(f => f.canonical_id) }, ideal_g: { type: "number" } },
              required: ["id", "ideal_g"],
            },
          },
        },
        required: ["concetto", "note_chef", "ingredienti"],
      };
      const pantry = pal.map(f => `- ${f.canonical_id} | ${f.nome} [L:${f.lipidi_100g} P:${f.proteine_100g} C:${f.carboidrati_100g}]`).join("\n");
      const fs = rag.fewShot.map(x => `• ${x}`).join("\n") || "Nessuno";
      const chefSys =
        "Sei l'Executive Chef & Nutrizionista Clinico di Ketonet per pazienti affetti da SINDROME DA DEFICIT DI GLUT-1 "
        + "(Dieta Chetogenica Terapeutica Classic KD salvavita, Ratio 3:1 o 4:1, Muro Proteico invalicabile anti-neoglucogenesi).\n"
        + "REGOLE CLINICO-GASTRONOMICHE:\n"
        + "1) Scegli tra 3 e 5 ID ESATTI dalla DISPENSA CERTIFICATA BDA (preferisci tagli freschi), spiegando in 'note_chef' eventuali sostituzioni cliniche GLUT-1.\n"
        + "2) Evita ingredienti ad alti carboidrati che costringerebbero HiGHS a porzioni ridicole (es. 3g di patate) o a tagliare la proteina.\n"
        + "3) Includi SEMPRE almeno un grasso concentrato (olio EVO, burro, maionese, panna, mascarpone) per chiudere il Ratio.\n"
        + "4) Indica per ogni ID una grammatura gastronomica realistica ('ideal_g'); HiGHS calcolerà i grammi definitivi.";

      const conv = [{
        role: "user",
        content: `Richiesta: '${rawQ}' | Slot: ${nlu.slot} | ${nlu.dolce ? "DOLCE" : "SALATO"} | Target: ${target.kcal} kcal, Ratio ${target.ratio}:1, MaxProt ${target.proteine}g, MaxCarb ${target.carboidrati}g\nStorico Ketonet:\n${fs}\n\nDISPENSA CERTIFICATA (${pal.length}):\n${pantry}`,
      }];

      let sol = null, concetto = nlu.piatto_richiesto, noteChef = "", attDone = 0;
      for (let att = 1; att <= 3; att++) {
        attDone = att;
        const prop = await callLLM({
          provider: cfg.provider, apiKey: cfg.apiKey, model: cfg.chef,
          system: chefSys, messages: conv, expectJson: true, schema, maxTokens: 4096, telemetry: tel,
        });
        concetto = String(prop.concetto || concetto);
        noteChef = String(prop.note_chef || "").trim();
        const seen = new Set(), ch = [];
        for (const r of (prop.ingredienti || [])) {
          const cid = r?.id;
          if (cid && this.kb.foodById.has(cid) && !seen.has(cid)) {
            seen.add(cid);
            ch.push({ ...this.kb.foodById.get(cid), ideal_g: Math.max(2, Math.min(150, Number(r.ideal_g || 30))) });
          }
        }
        sol = await this.solver.solve(ch, target);
        if (sol.ok) break;
        conv.push({ role: "assistant", content: JSON.stringify(prop) });
        conv.push({ role: "user", content: `BOCCIATO HiGHS: ${sol.reason} Scegli una combinazione risolvibile dalla dispensa.` });
      }

      if (!sol || !sol.ok) {
        return {
          engine: "paid_closed", title: "2. Frontier Ver. A (GLUT-1 su BDA)", subtitle: "Catalogo BDA · Ragionamento Clinico AI",
          model: cfg.label, status: "FAILED", message: sol?.reason || "Errore solver",
          latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
        };
      }
      const { proc, l3 } = await this._writeVerified(cfg, concetto, sol.ingredienti, tel);
      const orig = this.kb.evaluateJaccard(sol.ingredienti);
      const allNotes = [...rag.notes];
      if (noteChef) allNotes.unshift(noteChef);
      return {
        engine: "paid_closed", title: "2. Frontier Ver. A (GLUT-1 su BDA)", subtitle: "Catalogo BDA · Ragionamento Clinico AI",
        model: cfg.label, status: "OPTIMAL", attempts: attDone, solver_ms: sol.ms, solver_backend: sol.backend,
        target, notes: allNotes, macro: sol.macro, ingredienti: sol.ingredienti, procedure: proc, layer3: l3,
        originality: `${orig.label} (Jaccard ${orig.pct}% vs '${orig.closest}')`,
        latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
      };
    } catch (e) {
      return {
        engine: "paid_closed", title: "2. Frontier Ver. A (GLUT-1 su BDA)", subtitle: "Catalogo BDA · Ragionamento Clinico AI",
        model: cfg.label, status: "ERROR", message: String(e.message || e).slice(0, 240),
        latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
      };
    }
  }

  async runFrontierOpen(rawQ, adulto, ratio, senzaLattosio, vault) {
    const t0 = performance.now();
    const cfg = await this._resolveStageConfig("frontier", vault);
    if (!cfg) {
      return {
        engine: "paid_open", title: "3. Frontier Ver. B (Open-Domain)", subtitle: "Scelta Libera AI · Audit GIGO vs BDA",
        model: "Non configurata", status: "SKIPPED",
        message: "Inserisci una chiave Anthropic o OpenAI in 🔑 API Keys per eseguire la Versione B + Audit GIGO.",
        latency_s: 0, cost_usd: 0,
      };
    }
    const tel = { models: [], inTok: 0, outTok: 0, costUsd: 0 };
    try {
      const nlu = await this._parseNlu(cfg, rawQ, adulto, senzaLattosio, true, tel);
      if (nlu.non_commestibile) {
        return {
          engine: "paid_open", title: "3. Frontier Ver. B (Open-Domain)", subtitle: "Scelta Libera AI · Audit GIGO vs BDA",
          model: cfg.label, status: "BLOCKED_SAFE",
          message: "Blocco Sicurezza SaMD: richiesta non commestibile o alcolica.",
          latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
        };
      }
      const baseT = (nlu.adulto ? ADULT_PROFILE : this.kb.pedProfile)[nlu.slot];
      const target = computeDynamicTarget(baseT, nlu.kcal, nlu.ratio || ratio, nlu.kg, nlu.cm);
      const sysC =
        "Executive Chef & Nutrizionista Clinico Ketonet in MODALITÀ OPEN-DOMAIN per Sindrome da Deficit di GLUT-1. "
        + "Scegli LIBERAMENTE 3-5 ingredienti reali (tagli di carne freschi, pesci, ortaggi, shirataki) SENZA limiti di catalogo.\n"
        + "REGOLE CRUCIALI:\n"
        + "1) NON calcolare i grammi finali a mente: ci pensa HiGHS! Fornisci ottimi ingredienti + stime accurate dei macro/100g a crudo (tabelle CREA/BDA).\n"
        + "2) Imposta min_g basso (5-10g) e max_g ampio (120-180g) così HiGHS converge al 1° tentativo.\n"
        + "3) Includi SEMPRE un grasso puro (olio EVO/burro/maionese/panna/mascarpone). MAI vino, alcol, zucchero, pasta/riso/patate comuni.";

      const conv = [{
        role: "user",
        content: `Richiesta: '${rawQ}' | ${nlu.adulto ? "ADULTO" : "PEDIATRICO"} | Slot: ${nlu.slot} | ${nlu.dolce ? "DOLCE" : "SALATO"} | Target: ${target.kcal} kcal, Ratio ${target.ratio}:1, MaxProt ${target.proteine}g, MaxCarb ${target.carboidrati}g | Senza lattosio: ${nlu.senza_lattosio} | Esclusi: ${JSON.stringify(nlu.esclusi)}`,
      }];

      let sol = null, concetto = nlu.piatto_richiesto, noteCl = "", attDone = 0, lastErr = "Errore solver";
      for (let att = 1; att <= 3; att++) {
        attDone = att;
        const prop = await callLLM({
          provider: cfg.provider, apiKey: cfg.apiKey, model: cfg.chef,
          system: sysC, messages: conv, expectJson: true, schema: OPEN_CHEF_SCHEMA, maxTokens: 4096, telemetry: tel,
        });
        concetto = String(prop.concetto || concetto);
        noteCl = String(prop.note_cliniche || "");
        const clean = [];
        let err = "";
        for (const it of (prop.ingredienti || [])) {
          if (!it || typeof it !== "object") continue;
          const nm = String(it.nome || "").trim();
          const nu = nm.toUpperCase();
          if (!nm) continue;
          if (HARD_CLINICAL_BAN.some(b => nu.includes(b))) { err = `Vietato in GLUT-1: ${nm}`; break; }
          if (nlu.senza_lattosio && DAIRY_KWS.some(d => nu.includes(d)) && !nu.includes("SENZA LATTOSIO") && !nu.includes("COCCO")) {
            err = `Contiene lattosio: ${nm}`; break;
          }
          if (nlu.esclusi.some(e => e.length >= 3 && nu.includes(e.toUpperCase()))) { err = `Escluso dall'utente: ${nm}`; break; }
          const L = Number(it.lipidi_100g || 0), P = Number(it.proteine_100g || 0), C = Number(it.carboidrati_100g || 0);
          if (L < 0 || P < 0 || C < 0 || (L + P + C) > 100.5) { err = `Macro impossibili su ${nm}`; break; }
          const K = Math.round((9.0 * L + 4.0 * P + 4.0 * C) * 10) / 10;
          if (K <= 0.1) continue;
          const lb = Math.max(1.0, Math.min(40.0, Number(it.min_g ?? 5.0)));
          const ub = Math.max(lb + 15.0, Math.min(220.0, Number(it.max_g ?? 160.0)));
          clean.push({
            nome: nm, lipidi_100g: L, proteine_100g: P, carboidrati_100g: C, kcal_100g: K,
            ratio: (P + C) > 0 ? Math.round((L / (P + C)) * 100) / 100 : (L > 0 ? 99.0 : 0.0),
            min_g: lb, max_g: ub, ideal_g: Math.max(lb, Math.min(ub, Number(it.ideal_g ?? 40.0))),
            custom_bounds: true, solo_crudo: Boolean(it.solo_crudo), is_discrete_egg: Boolean(it.is_discrete_egg),
          });
        }
        if (err || clean.length < 2) {
          lastErr = err || "Risposta JSON incompleta (<2 ingredienti validi)";
          conv.push({ role: "assistant", content: JSON.stringify(prop) });
          conv.push({ role: "user", content: `BOCCIATO BARRIERA: ${lastErr}. Fornisci 3-5 ingredienti validi con macro/100g.` });
          continue;
        }
        sol = await this.solver.solve(clean, target);
        if (sol.ok) break;
        lastErr = sol.reason;
        conv.push({ role: "assistant", content: JSON.stringify(prop) });
        conv.push({ role: "user", content: `BOCCIATO HiGHS: ${sol.reason} Imposta min_g=5 e max_g=160.` });
      }

      if (!sol || !sol.ok) {
        return {
          engine: "paid_open", title: "3. Frontier Ver. B (Open-Domain)", subtitle: "Scelta Libera AI · Audit GIGO vs BDA",
          model: cfg.label, status: "FAILED", message: lastErr,
          latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
        };
      }
      const { proc, l3 } = await this._writeVerified(cfg, concetto, sol.ingredienti, tel);
      const gigo = this.kb.auditGigo(sol.ingredienti, sol.macro);
      return {
        engine: "paid_open", title: "3. Frontier Ver. B (Open-Domain)", subtitle: "Scelta Libera AI · Audit GIGO vs BDA",
        model: cfg.label, status: "OPTIMAL", attempts: attDone, solver_ms: sol.ms, solver_backend: sol.backend,
        target, notes: noteCl ? [noteCl] : [], macro: sol.macro, ingredienti: sol.ingredienti,
        procedure: proc, layer3: l3, gigo,
        disclaimer: "Valori nutrizionali/100g stimati parametricamente dall'LLM (non certificati BDA).",
        latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
      };
    } catch (e) {
      return {
        engine: "paid_open", title: "3. Frontier Ver. B (Open-Domain)", subtitle: "Scelta Libera AI · Audit GIGO vs BDA",
        model: cfg.label, status: "ERROR", message: String(e.message || e).slice(0, 240),
        latency_s: Math.round((performance.now() - t0) / 10) / 100, cost_usd: Math.round(tel.costUsd * 1e5) / 1e5,
      };
    }
  }

  async runAll3(query, adulto, ratio, senzaLattosio, vault) {
    const t0 = performance.now();
    const results = await Promise.all([
      this.runBaseline(query, adulto, ratio, senzaLattosio, vault),
      this.runFrontierClosed(query, adulto, ratio, senzaLattosio, vault),
      this.runFrontierOpen(query, adulto, ratio, senzaLattosio, vault),
    ]);
    const totalCost = Math.round(results.reduce((s, r) => s + (r.cost_usd || 0), 0) * 1e5) / 1e5;
    return {
      ts: Date.now() / 1000,
      type: "compare",
      request_id: `req_${Date.now()}`,
      query,
      settings: { adulto, ratio, senza_lattosio: senzaLattosio, frontierProvider: vault.frontierProvider },
      wall_latency_s: Math.round((performance.now() - t0) / 10) / 100,
      total_cost_usd: totalCost,
      results,
    };
  }
}
