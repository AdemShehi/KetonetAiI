/**
 * Ketonet AI v3.1 — Unified Browser LLM Adapter (Vendor-Agnostic)
 * Fixes: explicit error on rate-limit/503 exhaustion (no silent empty procedures),
 * Gemini TTS/audio/image exclusion, exact-match model priority, Groq fast default.
 */

const OPENAI_COMPAT_ENDPOINTS = {
  groq:       "https://api.groq.com/openai/v1",
  openai:     "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  gemini:     "https://generativelanguage.googleapis.com/v1beta/openai",
  github:     "https://models.github.ai/inference",
};

const PRICES_1M = {
  fable:  { in: 8.00, out: 40.00 },
  opus:   { in: 4.00, out: 20.00 },
  sonnet: { in: 2.00, out: 10.00 },
  haiku:  { in: 0.10, out: 0.50 },
  "gpt-4o-mini":  { in: 0.15, out: 0.60 },
  "gpt-4.1-mini": { in: 0.40, out: 1.60 },
  "gpt-4.1-nano": { in: 0.10, out: 0.40 },
  "gpt-4o":       { in: 2.50, out: 10.00 },
  "gpt-4.1":      { in: 2.00, out: 8.00 },
  "gpt-5":        { in: 1.25, out: 10.00 },
  "gpt-6":        { in: 0.10, out: 0.50 },
  "gemini-2.5-flash": { in: 0.15, out: 0.60 },
  "gemini-3":     { in: 0.75, out: 3.75 },
  "hydrogen":     { in: 1.50, out: 7.50 },
  "hy4":          { in: 0.834, out: 2.501 },
  ":free":        { in: 0.0, out: 0.0 },
};

function estimateCost(provider, model, inTok, outTok) {
  if (provider === "groq" || provider === "github") return 0.0;
  const ml = String(model || "").toLowerCase();
  if (ml.includes(":free")) return 0.0;
  let rates = { in: 1.0, out: 4.0 };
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

const modelCache = new Map();
const anthropicNoDisableThinking = new Set();

export async function listProviderModels(provider, apiKey) {
  if (!apiKey) throw new Error("Chiave API mancante.");
  const cacheKey = `${provider}:${apiKey.slice(0, 12)}`;
  if (modelCache.has(cacheKey)) return modelCache.get(cacheKey);

  let ids = [];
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
    ids = (d.data || []).map(m => m.id);
  } else if (provider === "gemini") {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`);
    if (!r.ok) throw new Error(`Gemini HTTP ${r.status}: ${await r.text()}`);
    const d = await r.json();
    ids = (d.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map(m => String(m.name || "").replace(/^models\//, ""))
      .filter(id => /gemini/i.test(id) && !/embedding|imagen|veo|aqa|tts|audio|image|live|robotics|computer-use/i.test(id));
  } else if (provider === "openrouter") {
    const r = await fetch("https://openrouter.ai/api/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!r.ok) throw new Error(`OpenRouter HTTP ${r.status}: ${await r.text()}`);
    const d = await r.json();
    const all = (d.data || []).map(m => m.id);
    const preferred = all.filter(id => /:free$|claude|gpt-|gemini|qwen|hy4/i.test(id));
    ids = preferred.slice(0, 60);
  } else if (provider === "github") {
    ids = ["openai/gpt-4o-mini", "openai/gpt-4o", "meta/llama-3.3-70b-instruct", "mistral-ai/mistral-small-2503"];
  } else {
    const base = OPENAI_COMPAT_ENDPOINTS[provider] || OPENAI_COMPAT_ENDPOINTS.openai;
    const r = await fetch(`${base}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!r.ok) throw new Error(`${provider.toUpperCase()} HTTP ${r.status}: ${await r.text()}`);
    const d = await r.json();
    const bad = ["whisper", "tts", "guard", "audio", "vision", "orpheus", "canopylabs", "playai", "safeguard", "embedding", "dall-e", "moderation"];
    ids = (d.data || []).map(m => m.id).filter(id => !bad.some(b => id.toLowerCase().includes(b)));
    if (provider === "openai") {
      ids = ids.filter(id => /^(gpt-|o[134])/.test(id)).sort().reverse();
    }
  }

  modelCache.set(cacheKey, ids);
  return ids;
}

export async function pickDefaultModel(provider, apiKey, preferred = "") {
  if (preferred) return preferred;
  let avail = [];
  try { avail = await listProviderModels(provider, apiKey); } catch {}

  const priorities = {
    groq: ["llama-3.3-70b-versatile", "meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3.8-27b", "qwen/qwen3-32b", "llama-3.1-8b-instant"],
    anthropic: ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-sonnet-4-6", "claude-haiku-4-5-20251001"],
    openai: ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4o", "gpt-4.1"],
    gemini: ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-2.5-flash", "gemini-2.0-flash"],
    openrouter: ["qwen/qwen3-32b:free", "meta-llama/llama-3.3-70b-instruct:free", "google/gemini-2.0-flash-exp:free"],
    github: ["openai/gpt-4o-mini"],
  };

  const list = priorities[provider] || [];
  for (const p of list) {
    const exact = avail.find(m => m.toLowerCase() === p.toLowerCase());
    if (exact) return exact;
  }
  for (const p of list) {
    const match = avail.find(m => m.toLowerCase().includes(p.toLowerCase()));
    if (match) return match;
  }
  return avail[0] || list[0] || "gpt-4o-mini";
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
    let gotResponse = false;
    let lastHttpErr = "";

    if (provider === "anthropic") {
      let useDisable = !anthropicNoDisableThinking.has(model) && !model.toLowerCase().includes("fable");
      for (let retry = 0; retry < 3; retry++) {
        const payload = { model, max_tokens: maxTokens, system: finalSystem, messages: localMsgs };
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
          lastHttpErr = `Anthropic ${r.status}: ${errTxt.slice(0, 220)}`;
          if (useDisable && (r.status === 400 || errTxt.toLowerCase().includes("thinking"))) {
            anthropicNoDisableThinking.add(model);
            useDisable = false;
            continue;
          }
          if (r.status === 429 || r.status === 529 || r.status === 503) {
            await sleep(2500 * (retry + 1));
            continue;
          }
          throw new Error(lastHttpErr);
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
        gotResponse = true;
        break;
      }
    } else {
      const base = OPENAI_COMPAT_ENDPOINTS[provider] || OPENAI_COMPAT_ENDPOINTS.openai;
      const url = `${base}/chat/completions`;
      const oaiMsgs = [{ role: "system", content: finalSystem }, ...localMsgs];

      for (let retry = 0; retry < 3; retry++) {
        const payload = {
          model,
          messages: oaiMsgs,
          temperature: expectJson ? 0.15 : 0.35,
        };
        if (provider === "openai" && /^(o[134]|gpt-5)/i.test(model)) {
          payload.max_completion_tokens = maxTokens;
          delete payload.temperature;
        } else {
          payload.max_tokens = Math.min(maxTokens, provider === "groq" ? 3072 : 4096);
        }
        if (expectJson && (provider === "openai" || provider === "gemini")) {
          payload.response_format = { type: "json_object" };
        }

        const headers = {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        };
        if (provider === "openrouter") {
          headers["HTTP-Referer"] = window.location.origin;
          headers["X-Title"] = "Ketonet AI Benchmark";
        }

        const r = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
        if (!r.ok) {
          const errTxt = await r.text();
          lastHttpErr = `${provider.toUpperCase()} ${r.status}: ${errTxt.slice(0, 220)}`;
          if (r.status === 429 || r.status === 503) {
            await sleep(3000 * (retry + 1));
            continue;
          }
          throw new Error(lastHttpErr);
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
        const rawContent = String(d.choices?.[0]?.message?.content || "");
        txt = rawContent.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*/g, "").trim();
        gotResponse = true;
        break;
      }
    }

    if (!gotResponse) {
      throw new Error(lastHttpErr || `${provider.toUpperCase()}: rate-limit o servizio temporaneamente non disponibile.`);
    }

    if (!expectJson) {
      const cleaned = txt.replace(/\*\*/g, "").trim();
      if (!cleaned) {
        throw new Error(`${provider.toUpperCase()}: risposta testuale vuota (possibile troncamento thinking su ${model}).`);
      }
      return cleaned;
    }

    const parsed = extractValidJson(txt);
    if (parsed) return parsed;
    localMsgs.push({ role: "assistant", content: txt || "{}" });
    localMsgs.push({ role: "user", content: "JSON non valido: restituisci SOLO l'oggetto JSON corretto senza markdown." });
  }
  return expectJson ? {} : "";
}
