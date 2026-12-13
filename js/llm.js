/**
 * Ketonet AI — Unified Browser LLM Adapter (Groq, Anthropic, OpenAI)
 * Direct HTTPS calls from user's browser using user's own API key (BYOK).
 */

export const ANTHROPIC_PRESETS = {
  sonnet_smart: { label: "Claude Sonnet + Haiku (~2¢)", nlu: "haiku", chef: "sonnet", writer: "sonnet" },
  haiku_eco:    { label: "Claude Haiku Eco (~0.2¢)",    nlu: "haiku", chef: "haiku",  writer: "haiku" },
  opus_pro:     { label: "Claude Opus Pro (~6¢)",       nlu: "haiku", chef: "opus",   writer: "sonnet" },
  fable_max:    { label: "Claude Fable Max (~15-30¢)",  nlu: "haiku", chef: "fable",  writer: "sonnet" },
};

const PRICES_1M = {
  // Anthropic approximate pricing ($/1M tok)
  fable:  { in: 8.00, out: 40.00 },
  opus:   { in: 4.00, out: 20.00 },
  sonnet: { in: 2.00, out: 10.00 },
  haiku:  { in: 0.10, out: 0.50 },
  // OpenAI approximate pricing ($/1M tok)
  "gpt-4o-mini": { in: 0.15, out: 0.60 },
  "gpt-4.1-mini":{ in: 0.40, out: 1.60 },
  "gpt-4.1-nano":{ in: 0.10, out: 0.40 },
  "gpt-4o":      { in: 2.50, out: 10.00 },
  "gpt-4.1":     { in: 2.00, out: 8.00 },
  "gpt-5":       { in: 1.25, out: 10.00 },
  "o3-mini":     { in: 1.10, out: 4.40 },
  // Groq Free Tier
  groq: { in: 0.0, out: 0.0 },
};

function estimateCost(provider, model, inTok, outTok) {
  if (provider === "groq") return 0.0;
  const ml = String(model || "").toLowerCase();
  let rates = { in: 1.5, out: 6.0 };
  for (const [k, r] of Object.entries(PRICES_1M)) {
    if (ml.includes(k)) { rates = r; break; }
  }
  return (inTok / 1e6) * rates.in + (outTok / 1e6) * rates.out;
}

export function extractValidJson(raw) {
  if (!raw) return null;
  const noThink = String(raw).replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const clean = noThink.replace(/```(?:json)?\s*/gi, "").replace(/```/g, "").trim();
  const cleanNt = clean.replace(/,\s*([}\]])/g, "$1");
  for (const cand of [clean, cleanNt]) {
    try {
      const obj = JSON.parse(cand);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
    } catch {}
  }
  // Balanced brace scan
  for (const cand of [clean, cleanNt]) {
    const start = cand.indexOf("{");
    if (start === -1) continue;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < cand.length; i++) {
      const ch = cand[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            try {
              const obj = JSON.parse(cand.slice(start, i + 1));
              if (obj && typeof obj === "object") return obj;
            } catch {}
            break;
          }
        }
      }
    }
  }
  return null;
}

const modelCache = { groq: null, anthropic: null, openai: null };
const anthropicNoDisableThinking = new Set();

export async function listProviderModels(provider, apiKey) {
  if (!apiKey) throw new Error("Chiave API mancante.");
  if (provider === "groq") {
    const r = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!r.ok) throw new Error(`Groq HTTP ${r.status}: ${await r.text()}`);
    const d = await r.json();
    const bad = ["whisper", "tts", "guard", "audio", "vision", "orpheus", "canopylabs", "playai", "safeguard"];
    const ids = (d.data || []).map(m => m.id).filter(id => !bad.some(b => id.toLowerCase().includes(b)));
    modelCache.groq = ids;
    return ids;
  }
  if (provider === "anthropic") {
    const r = await fetch("https://api.anthropic.com/v1/models", {
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
    });
    if (!r.ok) throw new Error(`Anthropic HTTP ${r.status}: ${await r.text()}`);
    const d = await r.json();
    const ids = (d.data || []).map(m => m.id);
    modelCache.anthropic = ids;
    return ids;
  }
  if (provider === "openai") {
    const r = await fetch("https://api.openai.com/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!r.ok) throw new Error(`OpenAI HTTP ${r.status}: ${await r.text()}`);
    const d = await r.json();
    const ids = (d.data || []).map(m => m.id).filter(id => /^(gpt-|o[134])/.test(id)).sort().reverse();
    modelCache.openai = ids;
    return ids;
  }
  throw new Error(`Provider non supportato: ${provider}`);
}

export async function pickBestGroqModel(apiKey, preferred = "") {
  if (preferred) return preferred;
  let avail = modelCache.groq;
  if (!avail) {
    try { avail = await listProviderModels("groq", apiKey); }
    catch { avail = ["llama-3.3-70b-versatile"]; }
  }
  const priority = [
    "qwen/qwen3.8-27b", "qwen/qwen3-32b", "qwen-2.5-32b",
    "llama-3.3-70b-versatile", "meta-llama/llama-4-scout-17b-16e-instruct",
    "llama-3.1-8b-instant", "gemma2-9b-it",
  ];
  for (const p of priority) if (avail.includes(p)) return p;
  return avail[0] || "llama-3.3-70b-versatile";
}

export async function resolveAnthropicModel(apiKey, hint) {
  let avail = modelCache.anthropic;
  if (!avail) {
    try { avail = await listProviderModels("anthropic", apiKey); }
    catch { avail = ["claude-sonnet-4-6", "claude-haiku-4-5-20251001"]; }
  }
  const hl = hint.toLowerCase();
  const match = avail.find(m => m.toLowerCase().includes(hl));
  return match || avail[0] || "claude-sonnet-4-6";
}

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

export async function callLLM({ provider, apiKey, model, system, messages, expectJson = false, schema = null, maxTokens = 4096, telemetry }) {
  let finalSystem = system;
  if (expectJson && schema) {
    const cleanSchema = JSON.parse(JSON.stringify(schema));
    try {
      const ep = cleanSchema.properties.ingredienti.items.properties.id;
      if (Array.isArray(ep.enum) && ep.enum.length > 15) delete ep.enum;
    } catch {}
    finalSystem += "\n\nOUTPUT OBBLIGATORIO: SOLO un singolo oggetto JSON valido (niente testo extra, niente markdown, usa apici singoli nei testi) conforme a:\n" + JSON.stringify(cleanSchema);
  }

  const localMsgs = messages.map(m => ({ role: m.role, content: m.content }));
  const maxAttempts = expectJson ? 2 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let txt = "";
    if (provider === "anthropic") {
      let useDisable = !anthropicNoDisableThinking.has(model) && !model.toLowerCase().includes("fable");
      for (let retry = 0; retry < 4; retry++) {
        const payload = {
          model,
          max_tokens: maxTokens,
          system: finalSystem,
          messages: localMsgs,
        };
        if (useDisable) payload.thinking = { type: "disabled" };

        const r = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true",
            "content-type": "application/json",
          },
          body: JSON.stringify(payload),
        });
        if (!r.ok) {
          const errTxt = await r.text();
          if (useDisable && (r.status === 400 || errTxt.toLowerCase().includes("thinking"))) {
            anthropicNoDisableThinking.add(model);
            useDisable = false;
            continue;
          }
          if (r.status === 429 || r.status === 529) {
            await sleep(3000 * (retry + 1));
            continue;
          }
          throw new Error(`Anthropic ${r.status}: ${errTxt.slice(0, 220)}`);
        }
        const d = await r.json();
        const inTok = Number(d.usage?.input_tokens || 0);
        const outTok = Number(d.usage?.output_tokens || 0);
        if (telemetry) {
          telemetry.models.push(model);
          telemetry.inTok += inTok;
          telemetry.outTok += outTok;
          telemetry.costUsd += estimateCost("anthropic", model, inTok, outTok);
        }
        txt = (d.content || []).filter(b => b.type === "text").map(b => b.text).join("").trim();
        break;
      }
    } else {
      // OpenAI or Groq (OpenAI-compatible Chat Completions)
      const url = provider === "groq"
        ? "https://api.groq.com/openai/v1/chat/completions"
        : "https://api.openai.com/v1/chat/completions";
      const oaiMsgs = [{ role: "system", content: finalSystem }, ...localMsgs];

      for (let retry = 0; retry < 4; retry++) {
        const payload = {
          model,
          messages: oaiMsgs,
          temperature: expectJson ? 0.15 : 0.35,
        };
        // Handle newer OpenAI reasoning models (o1/o3/gpt-5) max_completion_tokens
        if (provider === "openai" && /^(o[134]|gpt-5)/i.test(model)) {
          payload.max_completion_tokens = maxTokens;
          delete payload.temperature;
        } else {
          payload.max_tokens = Math.min(maxTokens, provider === "groq" ? 2048 : 4096);
        }
        if (expectJson && provider === "openai") {
          payload.response_format = { type: "json_object" };
        }

        const r = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        });
        if (!r.ok) {
          const errTxt = await r.text();
          if (r.status === 429) {
            await sleep(4000 * (retry + 1));
            continue;
          }
          throw new Error(`${provider.toUpperCase()} ${r.status}: ${errTxt.slice(0, 220)}`);
        }
        const d = await r.json();
        const inTok = Number(d.usage?.prompt_tokens || 0);
        const outTok = Number(d.usage?.completion_tokens || 0);
        if (telemetry) {
          telemetry.models.push(model);
          telemetry.inTok += inTok;
          telemetry.outTok += outTok;
          telemetry.costUsd += estimateCost(provider, model, inTok, outTok);
        }
        txt = String(d.choices?.[0]?.message?.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
        break;
      }
    }

    if (!expectJson) return txt.replace(/\*\*/g, "").trim();
    const parsed = extractValidJson(txt);
    if (parsed) return parsed;
    localMsgs.push({ role: "assistant", content: txt || "{}" });
    localMsgs.push({ role: "user", content: "JSON non valido: restituisci SOLO l'oggetto JSON corretto senza markdown." });
  }
  return expectJson ? {} : "";
}
