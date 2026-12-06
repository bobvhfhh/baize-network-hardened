import { HttpError } from "../../lib/http-error.js";
import { assertCloudflareId } from "./cloudflare-id.js";

const accessDomainComment = "一键加速优选域名";
const defaultTlsVersion = "1.2";
const sourceRecordTypes = new Set(["A", "AAAA", "CNAME"]);

function normalizeHostname(value, label) {
  const hostname = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\.+$/g, "");

  if (!hostname) {
    throw new HttpError(400, `请输入${label}`);
  }

  if (hostname.length > 253) {
    throw new HttpError(400, `${label}长度不能超过 253 个字符`);
  }

  if (
    hostname.includes("://") ||
    hostname.includes("/") ||
    hostname.startsWith(".") ||
    !hostname.includes(".")
  ) {
    throw new HttpError(400, `${label}格式无效，请填写域名而不是 URL`);
  }

  const labels = hostname.split(".");
  const valid = labels.every(
    (item) =>
      item.length >= 1 &&
      item.length <= 63 &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(item)
  );

  if (!valid) {
    throw new HttpError(400, `${label}格式无效`);
  }

  return hostname;
}

function normalizeCacheTtl(value) {
  const cacheTtl = Number(value ?? 0);

  if (!Number.isInteger(cacheTtl) || cacheTtl < 0) {
    throw new HttpError(400, "缓存时间必须是非负整数");
  }

  return cacheTtl;
}

function normalizeDeployInput(zoneId, input = {}) {
  assertCloudflareId(zoneId, "区域 ID");

  const zoneName = normalizeHostname(input.zoneName, "一级域名");
  const accessDomain = normalizeHostname(input.accessDomain, "访问域名");
  const targetDomain = normalizeHostname(input.targetDomain, "源站域名");
  const optimizedDomain = normalizeHostname(input.optimizedDomain, "优选域名");
  const fallbackOrigin = normalizeHostname(input.fallbackOrigin, "自有回退源域名");
  const cacheTtl = normalizeCacheTtl(input.cacheTtl);

  if (accessDomain !== zoneName && !accessDomain.endsWith(`.${zoneName}`)) {
    throw new HttpError(400, `访问域名必须属于 ${zoneName}`);
  }

  if (fallbackOrigin !== zoneName && !fallbackOrigin.endsWith(`.${zoneName}`)) {
    throw new HttpError(400, `自有回退源域名必须属于 ${zoneName}`);
  }

  if (fallbackOrigin === accessDomain) {
    throw new HttpError(400, "自有回退源域名必须与访问域名不同");
  }

  return {
    accessDomain,
    cacheTtl,
    fallbackOrigin,
    optimizedDomain,
    targetDomain,
    zoneId,
    zoneName,
  };
}

function isManagedAccessRecord(record, config) {
  return (
    record.type === "CNAME" &&
    record.name === config.accessDomain &&
    record.content === config.optimizedDomain &&
    record.comment === accessDomainComment
  );
}

function normalizeCustomHostname(hostname) {
  return {
    id: hostname.id,
    hostname: hostname.hostname,
    status: hostname.status || "",
    customOriginServer: hostname.custom_origin_server || "",
    sslStatus: hostname.ssl?.status || "",
    validationMethod: hostname.ssl?.method || "",
  };
}

function normalizeZoneName(zone = {}) {
  const name = String(zone.name || "").trim().toLowerCase();

  if (!name) {
    throw new HttpError(502, "Cloudflare 区域返回格式异常，请稍后重试。");
  }

  return name;
}

function speedDomainIdentity(value) {
  return normalizeHostname(value, "加速域名");
}

function customHostnameBody(config) {
  return {
    hostname: config.accessDomain,
    custom_origin_server: config.targetDomain,
    ssl: {
      method: "http",
      type: "dv",
      settings: {
        min_tls_version: defaultTlsVersion,
      },
    },
  };
}

function customHostnameUpdateBody(config) {
  const body = customHostnameBody(config);
  delete body.hostname;
  return body;
}

export class SpeedDeployService {
  constructor({ cloudflareClient, dnsRecordsService }) {
    this.cloudflareClient = cloudflareClient;
    this.dnsRecordsService = dnsRecordsService;
  }

  async deploy(zoneId, input) {
    const config = normalizeDeployInput(zoneId, input);
    const [zonePayload, records] = await Promise.all([
      this.cloudflareClient.get(`zones/${zoneId}`),
      this.dnsRecordsService.listRecords(config.zoneId),
    ]);

    if (config.zoneName !== normalizeZoneName(zonePayload.result || {})) {
      throw new HttpError(400, "域名区域名称与 Cloudflare Zone 不一致，请刷新域名列表后重试");
    }

    this.assertSourceDnsRecord(config, records);
    const fallbackRecord = this.assertFallbackDnsRecord(config, records);
    const existingHostname = await this.findCustomHostname(config.zoneId, config.accessDomain);
    const accessRecord = await this.ensureAccessDnsRecord(config, records);
    const sslSetting = await this.setStrictSsl(config);
    const fallbackOrigin = await this.setFallbackOrigin(config);
    const customHostname = await this.ensureCustomHostname(config, existingHostname);

    return {
      accessRecord,
      accessDomain: config.accessDomain,
      cacheTtl: config.cacheTtl,
      customHostname,
      fallbackOrigin,
      fallbackRecord,
      optimizedDomain: config.optimizedDomain,
      sslSetting,
      targetDomain: config.targetDomain,
      zoneId: config.zoneId,
      zoneName: config.zoneName,
    };
  }

  async listManagedDomains(zoneId) {
    assertCloudflareId(zoneId, "区域 ID");
    const [zonePayload, records, customHostnames, fallbackOrigin] = await Promise.all([
      this.cloudflareClient.get(`zones/${zoneId}`),
      this.dnsRecordsService.listRecords(zoneId),
      this.listCustomHostnames(zoneId).catch(() => []),
      this.getFallbackOrigin(zoneId).catch(() => ({ origin: "", status: "unknown" })),
    ]);
    const zoneName = normalizeZoneName(zonePayload.result || {});
    const managedAccessRecords = records.filter(
      (record) => record.type === "CNAME" && record.comment === accessDomainComment
    );
    const managedByName = new Map();

    for (const record of managedAccessRecords) {
      managedByName.set(record.name, {
        id: record.name,
        accessDomain: record.name,
        accessRecord: record,
        fallbackOrigin: fallbackOrigin.origin,
        fallbackOriginStatus: fallbackOrigin.status,
        optimizedDomain: record.content,
        targetDomain: "",
        cacheTtl: "0",
        status: "dns-ready",
        customHostname: null,
        createdAt: record.createdOn || record.modifiedOn || "",
      });
    }

    for (const hostname of customHostnames) {
      const normalized = normalizeCustomHostname(hostname);
      const existing = managedByName.get(normalized.hostname) || {
        id: normalized.hostname,
        accessDomain: normalized.hostname,
        accessRecord: null,
        fallbackOrigin: fallbackOrigin.origin,
        fallbackOriginStatus: fallbackOrigin.status,
        optimizedDomain: "",
        cacheTtl: "0",
        createdAt: "",
      };

      managedByName.set(normalized.hostname, {
        ...existing,
        customHostname: normalized,
        targetDomain: normalized.customOriginServer,
        status: normalized.status || existing.status || "unknown",
      });
    }

    return {
      zoneId,
      zoneName,
      fallbackOrigin,
      domains: [...managedByName.values()].sort((left, right) =>
        left.accessDomain.localeCompare(right.accessDomain)
      ),
    };
  }

  async deleteManagedDomain(zoneId, accessDomain) {
    assertCloudflareId(zoneId, "区域 ID");
    const hostname = speedDomainIdentity(accessDomain);
    const [records, customHostname] = await Promise.all([
      this.dnsRecordsService.listRecords(zoneId),
      this.findCustomHostname(zoneId, hostname).catch((error) => {
        if (error.statusCode === 404) {
          return null;
        }

        throw error;
      }),
    ]);
    const deleted = [];

    if (customHostname?.id) {
      await this.cloudflareClient.deleteAny(
        `zones/${zoneId}/custom_hostnames/${customHostname.id}`
      );
      deleted.push({ type: "custom_hostname", id: customHostname.id, name: hostname });
    }

    for (const record of records) {
      if (record.name !== hostname || record.comment !== accessDomainComment) {
        continue;
      }

      await this.dnsRecordsService.deleteRecord(zoneId, record.id);
      deleted.push({ type: "dns", id: record.id, name: record.name });
    }

    if (deleted.length === 0) {
      throw new HttpError(404, "未找到由面板管理的加速域名");
    }

    return { zoneId, accessDomain: hostname, deleted };
  }

  assertSourceDnsRecord(config, records) {
    const sourceBelongsToZone =
      config.targetDomain === config.zoneName ||
      config.targetDomain.endsWith(`.${config.zoneName}`);

    if (!sourceBelongsToZone) {
      return;
    }

    const hasSourceRecord = records.some(
      (record) =>
        record.name === config.targetDomain && sourceRecordTypes.has(record.type)
    );

    if (!hasSourceRecord) {
      throw new HttpError(
        409,
        `源站域名 ${config.targetDomain} 未添加 DNS 解析，请先添加 A、AAAA 或 CNAME 记录后再执行一键加速`
      );
    }
  }

  async ensureAccessDnsRecord(config, records) {
    const existingRecords = records.filter(
      (record) => record.name === config.accessDomain
    );

    if (existingRecords.length > 1) {
      throw new HttpError(
        409,
        `${config.accessDomain} 存在多条解析，请先清理后再执行一键加速`
      );
    }

    const recordBody = {
      type: "CNAME",
      name: config.accessDomain,
      content: config.optimizedDomain,
      ttl: 1,
      proxied: false,
      comment: accessDomainComment,
    };

    if (existingRecords.length === 1) {
      const [record] = existingRecords;

      if (isManagedAccessRecord(record, config) && record.proxied === false) {
        return record;
      }

      return this.dnsRecordsService.updateRecord(
        config.zoneId,
        record.id,
        recordBody
      );
    }

    return this.dnsRecordsService.createRecord(config.zoneId, recordBody);
  }

  assertFallbackDnsRecord(config, records) {
    const addressRecords = records.filter(
      (record) => record.name === config.fallbackOrigin && sourceRecordTypes.has(record.type)
    );

    if (addressRecords.length === 0 || addressRecords.some((record) => !record.proxied)) {
      throw new HttpError(
        409,
        `请先为自有回退源 ${config.fallbackOrigin} 添加已开启 Cloudflare 代理的 A、AAAA 或 CNAME 记录`
      );
    }

    return addressRecords[0];
  }

  async setStrictSsl(config) {
    const payload = await this.cloudflareClient.patch(
      `zones/${config.zoneId}/settings/ssl`,
      {
        value: "strict",
      }
    );

    return {
      id: payload.result?.id || "ssl",
      value: payload.result?.value || "strict",
      editable: payload.result?.editable !== false,
    };
  }

  async getFallbackOrigin(zoneId) {
    const payload = await this.cloudflareClient.get(
      `zones/${zoneId}/custom_hostnames/fallback_origin`
    );

    return {
      origin: payload.result?.origin || "",
      status: payload.result?.status || "unknown",
    };
  }

  async setFallbackOrigin(config) {
    const payload = await this.cloudflareClient.put(
      `zones/${config.zoneId}/custom_hostnames/fallback_origin`,
      {
        origin: config.fallbackOrigin,
      }
    );

    return {
      origin: payload.result?.origin || config.fallbackOrigin,
      status: payload.result?.status || "configured",
    };
  }

  async ensureCustomHostname(config, existingHostname) {
    const body = customHostnameBody(config);

    if (existingHostname?.id) {
      const payload = await this.cloudflareClient.patch(
        `zones/${config.zoneId}/custom_hostnames/${existingHostname.id}`,
        customHostnameUpdateBody(config)
      );

      return normalizeCustomHostname(payload.result || existingHostname);
    }

    const payload = await this.cloudflareClient.post(
      `zones/${config.zoneId}/custom_hostnames`,
      body
    );

    return normalizeCustomHostname(payload.result || body);
  }

  async findCustomHostname(zoneId, hostname) {
    const payload = await this.cloudflareClient.get(`zones/${zoneId}/custom_hostnames`, {
      hostname,
      page: 1,
      per_page: 50,
    });

    if (!Array.isArray(payload.result) || payload.result.some((item) => !item || typeof item !== "object")) {
      throw new HttpError(502, "Cloudflare API 返回自定义主机名格式异常");
    }

    const matches = payload.result.filter((item) => item.hostname === hostname);
    if (matches.length > 1 || (matches.length === 1 &&
      (typeof matches[0].id !== "string" || !/^[a-z\d_-]{1,128}$/i.test(matches[0].id)))) {
      throw new HttpError(502, "Cloudflare API 返回自定义主机名格式异常");
    }
    return matches[0] || null;
  }

  async listCustomHostnames(zoneId) {
    const hostnames = [];
    let page = 1;
    let totalPages = 1;

    do {
      const payload = await this.cloudflareClient.get(`zones/${zoneId}/custom_hostnames`, {
        page,
        per_page: 50,
      });

      if (!Array.isArray(payload.result)) {
        throw new HttpError(502, "Cloudflare API 返回自定义主机名格式异常");
      }

      hostnames.push(...payload.result);

      const pageCount = Number(payload.result_info?.total_pages);
      const totalCount = Number(payload.result_info?.total_count);
      totalPages = Number.isFinite(pageCount)
        ? Math.max(1, pageCount)
        : Number.isFinite(totalCount)
          ? Math.max(1, Math.ceil(totalCount / 50))
          : page;
      page += 1;
    } while (page <= totalPages);

    return hostnames;
  }
}

export const speedDeployConstants = {
  accessDomainComment,
  defaultTlsVersion,
};
