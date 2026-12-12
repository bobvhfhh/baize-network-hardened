import { HttpError } from "../../lib/http-error.js";
import { expiry, integer, invalidResponse, nameServers, upstreamDomain, upstreamId } from "./contracts.js";

export class DnsheProvider {
  constructor(account, request) { this.account = account; this.request = request; }

  async call(endpoint, action, params = {}, write = false) {
    const url = new URL("https://api005.dnshe.com/index.php?m=domain_hub");
    url.searchParams.set("endpoint", endpoint); url.searchParams.set("action", action);
    if (!write) for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    const data = await this.request(url, { method: write ? "POST" : "GET", headers: {
      "X-API-Key": this.account.apiKey, "X-API-Secret": this.account.apiSecret,
      ...(write ? { "Content-Type": "application/json" } : {}),
    }, ...(write ? { body: JSON.stringify(params) } : {}) });
    if (data.success !== true) throw new HttpError(502, "DNSHE 操作失败，请检查凭据、API 权限与域名委派状态");
    return data;
  }

  async listDomains() {
    const result = []; const ids = new Set(); const names = new Set(); let cursor = 0;
    for (let page = 0; page < 100; page++) {
      const data = await this.call("subdomains", "list", { cursor_id: cursor, per_page: 100, sort_by: "id", sort_dir: "asc" });
      if (!Array.isArray(data.subdomains) || data.subdomains.length > 500) throw invalidResponse();
      if (data.count !== undefined && integer(data.count, 0, 500) !== data.subdomains.length) throw invalidResponse();
      for (const item of data.subdomains) {
        const id = upstreamId(item?.id);
        if (ids.has(id)) throw invalidResponse(); ids.add(id);
        if (!item.full_domain && (typeof item.subdomain !== "string" || typeof item.rootdomain !== "string")) throw invalidResponse();
        const name = upstreamDomain(item.full_domain || `${item.subdomain}.${item.rootdomain}`);
        if (names.has(name)) throw invalidResponse(); names.add(name);
        try { result.push({ id, name, status: typeof item.status === "string" ? item.status : "unknown", expiresAt: expiry(item.expires_at), nameServers: nameServers(item.nameservers ?? item.name_servers ?? []) }); } catch { throw invalidResponse(); }
      }
      if (data.pagination === undefined) {
        if (data.subdomains.length >= 100) throw invalidResponse();
        return result;
      }
      const p = data.pagination;
      if (!p || (p.mode !== undefined && p.mode !== "cursor") || typeof p.has_more !== "boolean" || (p.cursor_id !== undefined && integer(p.cursor_id, 0, Number.MAX_SAFE_INTEGER) !== cursor)) throw invalidResponse();
      if (!p.has_more) return result;
      const next = integer(p.next_cursor_id, 1, Number.MAX_SAFE_INTEGER);
      if (next <= cursor || data.subdomains.length === 0) throw invalidResponse();
      cursor = next;
    }
    throw invalidResponse();
  }

  async listRecords(domain) {
    const data = await this.call("dns_records", "list", { subdomain_id: domain.id });
    if (!Array.isArray(data.records) || data.records.length > 10000) throw invalidResponse();
    if (data.count !== undefined && integer(data.count, 0, 10000) !== data.records.length) throw invalidResponse();
    const ids = new Set();
    return data.records.map((r) => {
      const id = upstreamId(r?.id); if (ids.has(id)) throw invalidResponse(); ids.add(id);
      if (typeof r.name !== "string" || (r.name !== domain.name && !r.name.endsWith(`.${domain.name}`)) || typeof r.type !== "string" || typeof r.content !== "string") throw invalidResponse();
      return { id, name: r.name, type: r.type, content: r.content, ttl: integer(r.ttl, 1, 2147483647), priority: r.priority == null ? null : integer(r.priority, 0, 65535) };
    });
  }

  async saveRecord(domain, input, recordId) {
    const params = { ...input, ...(recordId ? { id: integer(recordId, 1, Number.MAX_SAFE_INTEGER) } : { subdomain_id: integer(domain.id, 1, Number.MAX_SAFE_INTEGER) }) };
    const data = await this.call("dns_records", recordId ? "modify" : "create", params, true);
    const id = upstreamId(data.id ?? recordId);
    return { ...input, id, name: input.name === "@" ? domain.name : `${input.name}.${domain.name}` };
  }
  async deleteRecord(domain, recordId) { await this.call("dns_records", "delete", { id: integer(recordId, 1, Number.MAX_SAFE_INTEGER) }, true); }
}
