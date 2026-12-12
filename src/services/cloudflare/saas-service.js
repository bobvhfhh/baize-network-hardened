import { domainToASCII } from "node:url";
import { HttpError } from "../../lib/http-error.js";
import { assertCloudflareId, assertCloudflareResourceId } from "./cloudflare-id.js";
import { normalizeCloudflareZone } from "./zone-normalizer.js";
import { ZoneSettingsMutationQueue } from "./zone-settings-mutation-queue.js";
import { assertListPageLimit } from "./pagination.js";

function hostname(value) {
  if (typeof value !== "string") throw new HttpError(400, "请输入完整主机名。");
  const name = domainToASCII(value.trim().replace(/\.$/, "")).toLowerCase();
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) || /[/:?#@\s]/.test(value)) {
    throw new HttpError(400, "请输入完整主机名，不包含协议、端口或路径。");
  }
  return name;
}
function object(value) { return value && typeof value === "object" && !Array.isArray(value); }
function normalizeHostname(value) {
  if (!object(value) || typeof value.id !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(value.id) || typeof value.hostname !== "string") {
    throw new HttpError(502, "Cloudflare 自定义主机名返回格式异常。");
  }
  const ssl = object(value.ssl) ? value.ssl : {};
  return {
    id: value.id, hostname: value.hostname, status: value.status || "unknown",
    customOriginServer: value.custom_origin_server || "",
    ownershipVerification: object(value.ownership_verification) ? value.ownership_verification : null,
    ownershipVerificationHttp: object(value.ownership_verification_http) ? value.ownership_verification_http : null,
    verificationErrors: Array.isArray(value.verification_errors) ? value.verification_errors : [],
    ssl: { status: ssl.status || "unknown", method: ssl.method || "", type: ssl.type || "",
      validationRecords: Array.isArray(ssl.validation_records) ? ssl.validation_records : [],
      validationErrors: Array.isArray(ssl.validation_errors) ? ssl.validation_errors : [] },
  };
}

export class SaasService {
  constructor({ cloudflareClient, dnsRecordsService, zoneSettingsMutationQueue = new ZoneSettingsMutationQueue() }) {
    this.client = cloudflareClient;
    this.dns = dnsRecordsService;
    this.queue = zoneSettingsMutationQueue;
  }
  async zone(zoneId) {
    assertCloudflareId(zoneId, "域名 ID");
    const zone = normalizeCloudflareZone((await this.client.get(`zones/${zoneId}`)).result);
    if (zone.id !== zoneId) throw new HttpError(502, "Cloudflare 返回的域名与请求不一致。");
    return zone;
  }
  async fallback(zoneId) {
    try {
      const { result } = await this.client.get(`zones/${zoneId}/custom_hostnames/fallback_origin`);
      if (!object(result) || typeof result.origin !== "string") throw new HttpError(502, "Cloudflare 回退源返回格式异常。");
      return { origin: result.origin, status: result.status || "unknown" };
    } catch (error) {
      if (error.statusCode === 404) return { origin: "", status: "unconfigured" };
      throw error;
    }
  }
  async hostnames(zoneId) {
    const items = [], ids = new Set(), names = new Set();
    let totalPages = 1;
    for (let page = 1; page <= totalPages; page += 1) {
      assertListPageLimit(page);
      const payload = await this.client.get(`zones/${zoneId}/custom_hostnames`, { page, per_page: 50 });
      if (!Array.isArray(payload.result)) throw new HttpError(502, "Cloudflare 自定义主机名列表格式异常。");
      for (const item of payload.result.map(normalizeHostname)) {
        if (ids.has(item.id) || names.has(item.hostname.toLowerCase())) throw new HttpError(502, "Cloudflare 自定义主机名列表存在重复资源。");
        ids.add(item.id); names.add(item.hostname.toLowerCase()); items.push(item);
      }
      const reported = payload.result_info?.total_pages;
      const count = payload.result_info?.total_count;
      if ((reported !== undefined && (!Number.isInteger(Number(reported)) || Number(reported) < 0)) ||
        (count !== undefined && (!Number.isInteger(Number(count)) || Number(count) < 0))) {
        throw new HttpError(502, "Cloudflare 自定义主机名分页格式异常。");
      }
      totalPages = reported !== undefined ? Math.max(1, Number(reported))
        : count !== undefined ? Math.max(1, Math.ceil(Number(count) / 50))
          : payload.result.length === 50 ? page + 1 : page;
      if (totalPages < page || (reported !== undefined && Number(reported) === 0 && payload.result.length)) throw new HttpError(502, "Cloudflare 自定义主机名分页格式异常。");
    }
    return items;
  }
  assertOrigin(zone, records, origin) {
    if (!origin.endsWith(`.${zone.name}`) && origin !== zone.name) throw new HttpError(400, "回退源必须属于当前 SaaS 域名。");
    const matches = records.filter((record) => record.name?.toLowerCase() === origin);
    if (!matches.some((record) => ["A", "AAAA", "CNAME"].includes(record.type) && record.proxied === true)) {
      throw new HttpError(400, "请先在当前域名创建开启 Cloudflare 代理的 A、AAAA 或 CNAME 回退源记录。");
    }
  }
  async getOverview(zoneId) {
    const zone = await this.zone(zoneId);
    const [fallback, hostnames, records] = await Promise.all([this.fallback(zoneId), this.hostnames(zoneId), this.dns.listRecords(zoneId)]);
    return { zone, fallback, hostnames, cnameTargets: records.filter((record) => record.type === "CNAME" && record.proxied && record.content?.toLowerCase() === fallback.origin.toLowerCase()) };
  }
  async setFallbackOrigin(zoneId, input = {}) {
    assertCloudflareId(zoneId, "域名 ID");
    const origin = hostname(input.origin);
    return this.queue.run(zoneId, async () => {
      const zone = await this.zone(zoneId);
      this.assertOrigin(zone, await this.dns.listRecords(zoneId), origin);
      const { result } = await this.client.put(`zones/${zoneId}/custom_hostnames/fallback_origin`, { origin });
      if (!object(result) || result.origin !== origin) throw new HttpError(502, "回退源保存结果未确认，请刷新状态。");
      return { origin, status: result.status || "pending" };
    });
  }
  async createCnameTarget(zoneId, input = {}) {
    assertCloudflareId(zoneId, "域名 ID");
    const name = hostname(input.hostname);
    return this.queue.run(zoneId, async () => {
      const zone = await this.zone(zoneId);
      const fallback = await this.fallback(zoneId);
      const records = await this.dns.listRecords(zoneId);
      if (!fallback.origin) throw new HttpError(400, "请先配置 SaaS 回退源。");
      this.assertOrigin(zone, records, hostname(fallback.origin));
      if (!name.endsWith(`.${zone.name}`) || name === fallback.origin) throw new HttpError(400, "CNAME 入口须为当前域名的子域名，并与回退源不同。");
      const existing = records.filter((record) => record.name?.toLowerCase() === name);
      if (existing.length === 1 && existing[0].type === "CNAME" && existing[0].proxied && existing[0].content?.toLowerCase() === fallback.origin.toLowerCase()) return existing[0];
      if (existing.length) throw new HttpError(409, "该入口已存在 DNS 记录，请选择其他名称或先处理冲突。");
      const written = await this.dns.createRecord(zoneId, { type: "CNAME", name, content: fallback.origin, proxied: true, ttl: 1, comment: "SaaS CNAME 入口" });
      if (written.name?.toLowerCase() !== name || written.content?.toLowerCase() !== fallback.origin.toLowerCase() || written.type !== "CNAME" || !written.proxied) {
        throw new HttpError(502, "CNAME 入口创建结果未确认，请刷新 DNS 记录后重试。");
      }
      return written;
    });
  }
  async createHostname(zoneId, input = {}) {
    assertCloudflareId(zoneId, "域名 ID");
    const name = hostname(input.hostname), method = input.method || "http";
    if (!["http", "txt"].includes(method)) throw new HttpError(400, "证书验证方式请选择 HTTP 或 TXT。");
    return this.queue.run(zoneId, async () => {
      const zone = await this.zone(zoneId);
      if (name === zone.name.toLowerCase()) throw new HttpError(400, "自定义主机名不能与 SaaS 域名根域相同。");
      const origin = await this.fallback(zoneId);
      if (!origin.origin) throw new HttpError(400, "请先配置 SaaS 回退源。");
      this.assertOrigin(zone, await this.dns.listRecords(zoneId), hostname(origin.origin));
      const existing = await this.hostnames(zoneId);
      if (existing.some((item) => item.hostname.toLowerCase() === name)) throw new HttpError(409, "该自定义主机名已存在，请刷新状态。");
      const result = normalizeHostname((await this.client.post(`zones/${zoneId}/custom_hostnames`, { hostname: name, ssl: { method, type: "dv" } })).result);
      if (result.hostname.toLowerCase() !== name) throw new HttpError(502, "自定义主机名创建结果未确认，请刷新状态。");
      return result;
    });
  }
  async deleteHostname(zoneId, id) {
    assertCloudflareId(zoneId, "域名 ID");
    assertCloudflareResourceId(id, "自定义主机名 ID");
    return this.queue.run(zoneId, async () => {
      const current = normalizeHostname((await this.client.get(`zones/${zoneId}/custom_hostnames/${id}`)).result);
      if (current.id !== id) throw new HttpError(502, "自定义主机名身份不一致，请刷新后重试。");
      const { result } = await this.client.delete(`zones/${zoneId}/custom_hostnames/${id}`);
      if (!object(result) || result.id !== id) throw new HttpError(502, "删除结果未确认，请刷新状态。");
      return { success: true };
    });
  }
}
