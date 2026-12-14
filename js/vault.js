/**
 * Ketonet AI — Vendor-Agnostic 3-Slot BYOK Vault & Engine Toggle Persistence
 * Credentials remain strictly in local browser storage (Zero-Knowledge).
 */

const STORAGE_KEY = "ketonet_byok_vault_v3";

const DEFAULT_SLOT = () => ({ key: "", model: "", provider: "" });

const DEFAULT_VAULT = {
  persist: true,
  datasetPassword: "",
  enabledEngines: [true, true, true], // [Baseline, BDA Clinico, Open + GIGO]
  slots: [DEFAULT_SLOT(), DEFAULT_SLOT(), DEFAULT_SLOT()],
};

export function detectProviderFromKey(rawKey) {
  const k = String(rawKey || "").trim();
  if (!k) return "";
  if (k.startsWith("gsk_")) return "groq";
  if (k.startsWith("sk-ant-")) return "anthropic";
  if (k.startsWith("sk-or-")) return "openrouter";
  if (k.startsWith("AIza")) return "gemini";
  if (k.startsWith("github_pat_") || k.startsWith("ghp_")) return "github";
  if (k.startsWith("sk-")) return "openai";
if (k.startsWith("AIza") || k.startsWith("AQ.")) return "gemini";  return "openai";
}

export function providerDisplayName(prov) {
  const map = {
    groq: "Groq",
    anthropic: "Anthropic",
    openai: "OpenAI",
    gemini: "Gemini",
    openrouter: "OpenRouter",
    github: "GitHub Models",
  };
  return map[prov] || "Auto";
}

function normalizeVault(data, persist) {
  const rawSlots = Array.isArray(data?.slots) ? data.slots : [];
  const slots = [0, 1, 2].map(i => {
    const s = rawSlots[i] || {};
    const key = String(s.key || "").trim();
    return {
      key,
      model: String(s.model || "").trim(),
      provider: key ? (s.provider || detectProviderFromKey(key)) : "",
    };
  });
  let enabled = Array.isArray(data?.enabledEngines) && data.enabledEngines.length === 3
    ? data.enabledEngines.map(Boolean)
    : [true, true, true];
  if (!enabled.some(Boolean)) enabled = [true, false, false];
  return {
    persist: Boolean(persist),
    datasetPassword: String(data?.datasetPassword || "").trim(),
    enabledEngines: enabled,
    slots,
  };
}

export function loadVault() {
  try {
    const rawLocal = localStorage.getItem(STORAGE_KEY);
    if (rawLocal) return normalizeVault(JSON.parse(rawLocal), true);
    const rawSession = sessionStorage.getItem(STORAGE_KEY);
    if (rawSession) return normalizeVault(JSON.parse(rawSession), false);
    // Seamless migration from v2
    const v2Raw = localStorage.getItem("ketonet_byok_vault_v2") || sessionStorage.getItem("ketonet_byok_vault_v2");
    if (v2Raw) {
      const v2 = JSON.parse(v2Raw);
      return normalizeVault(v2, Boolean(localStorage.getItem("ketonet_byok_vault_v2")));
    }
  } catch (e) {
    console.warn("Vault load fallback:", e);
  }
  return normalizeVault(DEFAULT_VAULT, true);
}

export function saveVault(data) {
  const clean = normalizeVault(data, data.persist ?? true);
  try {
    if (clean.persist) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
      sessionStorage.removeItem(STORAGE_KEY);
    } else {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch (e) {
    console.error("Vault save error:", e);
  }
  return clean;
}

export function clearVault() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {}
  return normalizeVault(DEFAULT_VAULT, true);
}

export function hasAnyKey(vault) {
  return vault.slots.some(s => Boolean(s.key));
}

export function resolveSlotForColumn(vault, colIndex) {
  if (vault.slots[colIndex]?.key) return vault.slots[colIndex];
  for (let i = colIndex - 1; i >= 0; i--) {
    if (vault.slots[i]?.key) return vault.slots[i];
  }
  return vault.slots.find(s => Boolean(s.key)) || null;
}

export function getActiveProviders(vault) {
  const set = new Set();
  for (const s of vault.slots) {
    if (s.key) set.add(providerDisplayName(s.provider || detectProviderFromKey(s.key)));
  }
  return Array.from(set);
}
