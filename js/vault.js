/**
 * Ketonet AI — Zero-Knowledge API Key Vault (BYOK)
 * Keys are stored ONLY locally in the user's browser (localStorage or sessionStorage).
 * No key is ever transmitted to GitHub or any third-party server other than the official LLM API.
 */

const STORAGE_KEY = "ketonet_byok_vault_v1";

const DEFAULT_VAULT = {
  persist: true, // true => localStorage (survives browser restart), false => sessionStorage
  datasetPassword: "",
  groqKey: "",
  groqModel: "",
  anthropicKey: "",
  anthropicPreset: "sonnet_smart",
  openaiKey: "",
  openaiModel: "gpt-4o-mini",
  frontierProvider: "anthropic", // "anthropic" | "openai"
  singleProviderMode: true, // if only 1 provider key is set, allow testing all 3 columns with it
};

export function loadVault() {
  try {
    const rawLocal = localStorage.getItem(STORAGE_KEY);
    if (rawLocal) return { ...DEFAULT_VAULT, ...JSON.parse(rawLocal), persist: true };
    const rawSession = sessionStorage.getItem(STORAGE_KEY);
    if (rawSession) return { ...DEFAULT_VAULT, ...JSON.parse(rawSession), persist: false };
  } catch (e) {
    console.warn("Vault load fallback:", e);
  }
  return { ...DEFAULT_VAULT };
}

export function saveVault(data) {
  const clean = {
    ...DEFAULT_VAULT,
    ...data,
    groqKey: (data.groqKey || "").trim(),
    anthropicKey: (data.anthropicKey || "").trim(),
    openaiKey: (data.openaiKey || "").trim(),
    datasetPassword: (data.datasetPassword || "").trim(),
  };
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
  return { ...DEFAULT_VAULT };
}

export function hasAnyKey(vault) {
  return Boolean(vault.groqKey || vault.anthropicKey || vault.openaiKey);
}

export function getActiveProviders(vault) {
  const list = [];
  if (vault.groqKey) list.push("Groq");
  if (vault.anthropicKey) list.push("Anthropic");
  if (vault.openaiKey) list.push("OpenAI");
  return list;
}
