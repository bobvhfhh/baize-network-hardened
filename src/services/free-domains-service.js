import { HttpError } from "../lib/http-error.js";
import { capabilities, domainName, expiry, identifier, nameServers, text, validateRecord } from "./domain-providers/contracts.js";
import { requestJson } from "./domain-providers/http-client.js";
import { DnsheProvider } from "./domain-providers/dnshe.js";
import { GnameProvider } from "./domain-providers/gname.js";

const safeAccount = (a) => ({ id: a.id, provider: a.provider, name: a.name, mode: a.provider === "digitalplat" ? "manual" : "api", capabilities: capabilities(a.provider) });

export class FreeDomainsService {
  constructor({ store, fetchImpl = fetch, requestTimeoutMs = 15000 }) {
    Object.assign(this, { store, fetchImpl, requestTimeoutMs });
  }

  listAccounts() { return this.store.listDomainProviderAccounts().map(safeAccount); }
  createAccount(input = {}) {
    const provider = text(input.provider, 30).toLowerCase();
    const name = text(input.name, 100);
    if (!["dnshe", "gname", "digitalplat"].includes(provider) || !name) throw new HttpError(400, "服务商或账号名称无效");
    const apiKey = provider === "digitalplat" ? "" : text(input.apiKey, 2048);
    const apiSecret = provider === "digitalplat" ? "" : text(input.apiSecret, 2048);
    if (provider !== "digitalplat" && (!apiKey || !apiSecret || /[\r\n\u0000-\u001f\u007f]/.test(apiKey + apiSecret))) throw new HttpError(400, "请填写有效的 API 凭据");
    return safeAccount(this.store.createDomainProviderAccount({ provider, name, apiKey, apiSecret }));
  }
  account(id) {
    const account = this.store.getDomainProviderAccount(identifier(id));
    if (!account) throw new HttpError(404, "服务商账号不存在");
    return account;
  }
  deleteAccount(id) { this.account(id); this.store.deleteDomainProviderAccount(id); return { success: true }; }
  adapter(account) {
    if (account.provider === "digitalplat") throw new HttpError(400, "DigitalPlat 当前为手动清单，请在 DNS 托管商管理记录");
    const request = (url, options) => requestJson(this.fetchImpl, url, options, this.requestTimeoutMs);
    return account.provider === "dnshe" ? new DnsheProvider(account, request) : new GnameProvider(account, request);
  }
  async listDomains(id) {
    const account = this.account(id);
    if (account.provider === "digitalplat") return this.store.listImportedProviderDomains(id).map((d) => ({ ...d, status: d.expiresAt && Date.parse(d.expiresAt) < Date.now() ? "expired" : "manual", source: "manual" }));
    return this.adapter(account).listDomains();
  }
  importDomain(id, input = {}) {
    const account = this.account(id);
    if (account.provider !== "digitalplat") throw new HttpError(400, "该服务商通过 API 同步域名");
    const domain = { name: domainName(input.name), expiresAt: expiry(input.expiresAt), nameServers: nameServers(input.nameServers ?? []) };
    this.store.importProviderDomain(id, domain);
    return { ...domain, id: domain.name, status: domain.expiresAt && Date.parse(domain.expiresAt) < Date.now() ? "expired" : "manual", source: "manual" };
  }
  removeImportedDomain(id, domain) {
    const account = this.account(id);
    if (account.provider !== "digitalplat") throw new HttpError(400, "仅支持移除手动导入的域名");
    if (!this.store.removeImportedProviderDomain(id, domainName(domain))) throw new HttpError(404, "手动域名不存在");
    return { success: true };
  }
  async ownedDomain(id, domain) {
    const name = domainName(domain);
    const account = this.account(id);
    const adapter = this.adapter(account);
    const owned = (await adapter.listDomains()).find((d) => d.name === name);
    if (!owned) throw new HttpError(404, "域名不属于当前服务商账号");
    return { account, adapter, domain: owned };
  }
  async listRecords(id, domain) {
    const context = await this.ownedDomain(id, domain);
    return context.adapter.listRecords(context.domain);
  }
  async saveRecord(id, domain, input, recordId = "") {
    const context = await this.ownedDomain(id, domain);
    const data = validateRecord(input, context.domain.name, context.account.provider);
    if (context.account.provider === "gname" && !recordId && data.type === "MX" && data.ttl > 600) throw new HttpError(400, "Gname 新增 MX 记录的 TTL 必须为 1–600 的整数");
    if (context.account.provider === "gname" && !recordId && data.type !== "MX" && data.ttl !== 600) throw new HttpError(400, "Gname 新增非 MX 记录的 TTL 必须为 600 秒");
    let current;
    if (recordId) {
      recordId = identifier(recordId);
      current = (await context.adapter.listRecords(context.domain)).find((r) => r.id === recordId);
      if (!current) throw new HttpError(404, "DNS 记录不属于当前域名");
    }
    return context.adapter.saveRecord(context.domain, data, recordId, current);
  }
  async deleteRecord(id, domain, recordId) {
    const context = await this.ownedDomain(id, domain);
    recordId = identifier(recordId);
    if (!(await context.adapter.listRecords(context.domain)).some((r) => r.id === recordId)) throw new HttpError(404, "DNS 记录不属于当前域名");
    await context.adapter.deleteRecord(context.domain, recordId);
    return { success: true };
  }
}
