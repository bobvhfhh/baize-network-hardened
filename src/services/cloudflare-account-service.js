import { hasCloudflareCredentials, normalizeCloudflareCredentials } from "./cloudflare-credentials.js";
import { HttpError } from "../lib/http-error.js";

function maskEmail(email) {
  const [name = "", domain = ""] = String(email).split("@");

  if (!name || !domain) {
    return "";
  }

  const visible = name.length <= 2 ? name.slice(0, 1) : name.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(3, name.length - visible.length))}@${domain}`;
}

function normalizeAccount(account) {
  if (!account) {
    return null;
  }

  const credentials = normalizeCloudflareCredentials(account);

  if (!hasCloudflareCredentials(credentials)) {
    return null;
  }

  const id = String(account.id || "").trim();
  const name = String(account.name || account.label || "").trim();

  if (!id) {
    return null;
  }

  return {
    ...credentials,
    id,
    name: name || maskEmail(credentials.email) || "Cloudflare API Token",
    source: account.source || "env",
  };
}

export { maskEmail };

export class CloudflareAccountService {
  constructor({ store } = {}) {
    this.store = store;
  }

  listAccounts() {
    return (this.store?.listCloudflareAccounts() || []).map(normalizeAccount).filter(Boolean);
  }

  hasAccounts() {
    return Boolean(this.store?.hasCloudflareAccounts());
  }

  listSafe(activeAccountId = "") {
    return this.listAccounts().map((account) => ({
      active: account.id === activeAccountId,
      authType: account.authType,
      email: maskEmail(account.email),
      id: account.id,
      name: account.name,
      source: account.source,
    }));
  }

  getDefaultAccount() {
    return normalizeAccount(this.store?.getCloudflareAccount()) || null;
  }

  getAccount(accountId = "") {
    if (accountId) {
      return normalizeAccount(this.store?.getCloudflareAccount(accountId));
    }

    return this.getDefaultAccount();
  }

  findAccount(accountId = "") {
    return accountId ? normalizeAccount(this.store?.getCloudflareAccount(accountId)) : null;
  }

  hasAccount(accountId = "") {
    return Boolean(this.findAccount(accountId));
  }

  getSafeAccount(accountId = "") {
    const account = this.getAccount(accountId);

    if (!account) {
      return null;
    }

    return {
      authType: account.authType,
      email: maskEmail(account.email),
      id: account.id,
      name: account.name,
      source: account.source,
    };
  }

  getCredentials(accountId = "") {
    const account = this.getAccount(accountId);

    if (!account) {
      return normalizeCloudflareCredentials();
    }

    return {
      accountId: account.id,
      apiToken: account.apiToken,
      authType: account.authType,
      email: account.email,
      globalApiKey: account.globalApiKey,
      source: account.source,
    };
  }

  resolveSelectedAccountId(accountId = "") {
    if (accountId) {
      const account = this.findAccount(accountId);

      if (!account) {
        throw new HttpError(404, "所选 Cloudflare 账号不存在，请重新选择账号。");
      }

      return account.id;
    }

    return this.getDefaultAccount()?.id || "";
  }
}
