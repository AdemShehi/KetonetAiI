/**
 * Ketonet AI — Vendor-Agnostic 3-Slot BYOK Vault (Zero-Knowledge)
 * Users paste any API key into Slot 1, 2, or 3 without choosing a vendor.
 * Provider is auto-detected from key format and stored strictly in local browser storage.
 */

const STORAGE_KEY = "ketonet_byok_vault_v2";

const DEFAULT_SLOT = () => ({ key: "", model: "", provider: "" });

const DEFAULT_VAULT = {
  persist: true,
  datasetPassword: "",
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
  return "openai"; // fallback for OpenAI-compatible keys
}

export function providerDisplayName(prov) {
  const map = {
    groq: "Groq",
    anthropic: "Anthropic",
    openai: "OpenAI",
    gemini: "Google Gemini",
    openrouter: "OpenRouter",
    github: "GitHub Models",
  };
  return map[prov] || "Auto";
}

export function loadVault() {
  try {
    const rawLocal = localStorage.getItem(STORAGE_KEY);
    if (rawLocal) return normalizeVault(JSON.parse(rawLocal), true);
    const rawSession = sessionStorage.getItem(STORAGE_KEY);
    if (rawSession) return normalizeVault(JSON.parse(rawSession), false);
    // Migrate password/keys gently if user had v1 vault
    const v1Raw = localStorage.getItem("ketonet_byok_vault_v1");
    if (v1Raw) {
      const v1 = JSON.parse(v1Raw);
      const slots = [DEFAULT_SLOT(), DEFAULT_SLOT(), DEFAULT_SLOT()];
      let idx = 0;
      if (v1.groqKey && idx < 3) slots[idx++] = { key: v1.groqKey, model: v1.groqModel || "", provider: "groq" };
      if (v1.anthropicKey && idx < 3) slots[idx++] = { key: v1.anthropicKey, model: "", provider: "anthropic" };
      if (v1.openaiKey && idx < 3) slots[idx++] = { key: v1.openaiKey, model: v1.openaiModel || "", provider: "openai" };
      return normalizeVault({ persist: true, datasetPassword: v1.datasetPassword || "", slots }, true);
    }
  } catch (e) {
    console.warn("Vault load fallback:", e);
  }
  return { ...DEFAULT_VAULT, slots: [DEFAULT_SLOT(), DEFAULT_SLOT(), DEFAULT_SLOT()] };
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
  return {
    persist: Boolean(persist),
    datasetPassword: String(data?.datasetPassword || "").trim(),
    slots,
  };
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
    console.error("Errore salvataggio Vault:", e);
  }
  return clean;
}

export function clearVault() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {}
  return { ...DEFAULT_VAULT, slots: [DEFAULT_SLOT(), DEFAULT_SLOT(), DEFAULT_SLOT()] };
}

export function hasAnyKey(vault) {
  return vault.slots.some(s => Boolean(s.key));
}

export function resolveSlotForColumn(vault, colIndex) {
  // Cascade: Slot[colIndex] -> previous filled slot -> first filled slot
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
