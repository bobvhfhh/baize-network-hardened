import { createHash } from "node:crypto";
import { HttpError } from "../../lib/http-error.js";
import { expiry, integer, invalidResponse, nameServers, relativeName, upstreamDomain, upstreamId } from "./contracts.js";

// PHP urlencode 的空格为 +，~、!、引号和括号也需要编码。
const phpEncode = (value) => encodeURIComponent(String(value).trim()).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, "+");
export class GnameProvider {
  constructor(account, request) { this.account = account; this.request = request; }
  async call(path, params) {
    const fields = { ...params, appid: this.account.apiKey, gntime: String(Math.floor(Date.now() / 1000)) };
    const canonical = Object.keys(fields).sort().map((key) => `${key}=${phpEncode(fields[key])}`).join("&");
    const gntoken = createHash("md5").update(canonical + this.account.apiSecret).digest("hex").toUpperCase();
    const data = await this.request(`https://api.gname.net/api/${path}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `${canonical}&gntoken=${gntoken}` });
    if (data.code !== 1) throw new HttpError(502, "Gname 操作失败，请检查凭据、经销商 API 权限与 DNS 托管状态");
    return data;
  }
  async pages(path, params = {}) {
    const result = []; let total;
    for (let page = 1; page <= 100; page++) {
      const data = await this.call(path, { ...params, page, limit: 100 });
      if (!Array.isArray(data.data)) throw invalidResponse();
      const count = integer(data.count, 0, 10000);
      const size = integer(data.pagesize, 1, 500);
      if (integer(data.page, 1, 100) !== page || data.data.length > size || (total !== undefined && count !== total)) throw invalidResponse();
      total = count; result.push(...data.data);
      if (result.length > total || (result.length < total && data.data.length !== size)) throw invalidResponse();
      if (result.length === total) return result;
    }
    throw invalidResponse();
  }
  async listDomains() {
    const rows = await this.pages("domain/list"); const ids = new Set();
    return rows.map((r) => {
      const id = upstreamId(r?.id); if (ids.has(id)) throw invalidResponse(); ids.add(id);
      try { return { id, name: upstreamDomain(r.ym), status: String(r.zt ?? "unknown"), expiresAt: expiry(r.dqsj), nameServers: nameServers(typeof r.ymdns === "string" && r.ymdns ? r.ymdns.split(",").map((n) => n.trim()) : []), dnsPaused: String(r.jx_ting) === "1" }; } catch { throw invalidResponse(); }
    });
  }
  async listRecords(domain) {
    const rows = await this.pages("resolution/list", { ym: domain.name }); const ids = new Set();
    return rows.map((r) => {
      const id = upstreamId(r?.id); if (ids.has(id)) throw invalidResponse(); ids.add(id);
      if (upstreamDomain(r.ym) !== domain.name || typeof r.zjt !== "string" || typeof r.lx !== "string" || typeof r.jxz !== "string") throw invalidResponse();
      let relative; try { relative = relativeName(r.zjt, domain.name); } catch { throw invalidResponse(); }
      return { id, name: relative === "@" ? domain.name : `${relative}.${domain.name}`, type: r.lx, content: r.jxz, ttl: r.ttl == null ? null : integer(r.ttl, 1, 86400), priority: r.lx === "MX" ? integer(r.mx, 0, 50) : null, line: String(r.xlid ?? "0"), status: String(r.zt ?? "unknown") };
    });
  }
  async saveRecord(domain, input, recordId, current) {
    const data = await this.call(`resolution/${recordId ? "edit" : "add"}`, { ym: domain.name, lx: input.type, zj: input.name, jlz: input.content, mx: input.priority ?? 0, ttl: input.ttl, xl: current?.line ?? "0", ...(recordId ? { jxid: recordId } : {}) });
    return { ...input, id: recordId || upstreamId(data.data), name: input.name === "@" ? domain.name : `${input.name}.${domain.name}` };
  }
  async deleteRecord(domain, recordId) { await this.call("resolution/delete", { ym: domain.name, jxid: recordId }); }
}
