import { HttpError } from "../../lib/http-error.js";
import { assertCloudflareId } from "./cloudflare-id.js";
import { speedDeployManagedComment } from "./dns-records-service.js";
import { ZoneSettingsMutationQueue } from "./zone-settings-mutation-queue.js";
import { assertListPageLimit } from "./pagination.js";

const accessDomainComment = speedDeployManagedComment;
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

  if (cacheTtl !== 0) {
    throw new HttpError(400, "SaaS 加速不支持设置缓存时间，请在域名缓存设置或页面规则中配置。");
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
  if (!hostname || typeof hostname !== "object" || Array.isArray(hostname) ||
      typeof hostname.id !== "string" || !hostname.id.trim() ||
      typeof hostname.hostname !== "string" || !hostname.hostname.trim()) {
    throw new HttpError(502, "Cloudflare 自定义主机名返回格式异常。");
  }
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

function customHostnameUpdateBody(config, hostname) {
  const body = customHostnameBody(config);
  delete body.hostname;
  body.ssl.settings = { ...hostname?.ssl?.settings, ...body.ssl.settings };
  return body;
}

function assertRestorableCustomHostname(hostname) {
  if (!hostname) return;
  if (typeof hostname.custom_origin_server !== "string" || !hostname.custom_origin_server.trim() ||
      !hostname.ssl || typeof hostname.ssl !== "object" || Array.isArray(hostname.ssl) ||
      typeof hostname.ssl.method !== "string" || !hostname.ssl.method ||
      typeof hostname.ssl.type !== "string" || !hostname.ssl.type ||
      !hostname.ssl.settings || typeof hostname.ssl.settings !== "object" || Array.isArray(hostname.ssl.settings) ||
      typeof hostname.ssl.settings.min_tls_version !== "string" || !hostname.ssl.settings.min_tls_version) {
    throw new HttpError(502, "现有自定义主机名缺少可恢复的源站或 SSL 配置，已停止部署。请先在 Cloudflare 核对该主机名。");
  }
}

function customHostnameConfiguration(hostname) {
  const ssl = {};
  for (const key of ["method", "type", "settings"]) {
    if (Object.hasOwn(hostname.ssl || {}, key)) ssl[key] = hostname.ssl[key];
  }
  return { custom_origin_server: hostname.custom_origin_server, ssl };
}

function sameCustomHostnameConfiguration(left, right) {
  return left.custom_origin_server === right.custom_origin_server &&
    left.ssl?.method === right.ssl?.method && left.ssl?.type === right.ssl?.type &&
    left.ssl?.settings?.min_tls_version === right.ssl?.settings?.min_tls_version;
}

function confirmAccessDnsRecord(record, config, recordId) {
  if (!record || (recordId && record.id !== recordId) || record.type !== "CNAME" ||
      typeof record.name !== "string" || record.name.toLowerCase() !== config.accessDomain ||
      typeof record.content !== "string" || record.content.toLowerCase() !== config.optimizedDomain ||
      record.proxied !== false || record.ttl !== 1) {
    throw new HttpError(502, "Cloudflare 加速 DNS 写入结果未确认，请重新读取后重试。");
  }
  return record;
}

function confirmCustomHostname(result, config, hostnameId) {
  const hostname = normalizeCustomHostname(result);
  if ((hostnameId && hostname.id !== hostnameId) || hostname.hostname.toLowerCase() !== config.accessDomain ||
      typeof result.custom_origin_server !== "string" || result.custom_origin_server.toLowerCase() !== config.targetDomain ||
      result.ssl?.method !== "http" || result.ssl?.type !== "dv" ||
      result.ssl?.settings?.min_tls_version !== defaultTlsVersion) {
    throw new HttpError(502, "Cloudflare 自定义主机名写入结果未确认，请重新读取后重试。");
  }
  return hostname;
}

export class SpeedDeployService {
  constructor({ cloudflareClient, dnsRecordsService, zoneSettingsMutationQueue }) {
    this.cloudflareClient = cloudflareClient;
    this.dnsRecordsService = dnsRecordsService;
    this.zoneSettingsMutationQueue = zoneSettingsMutationQueue || new ZoneSettingsMutationQueue();
  }

  async withZoneMutation(zoneId, operation) {
    return this.zoneSettingsMutationQueue.run(zoneId, operation);
  }

  async deploy(zoneId, input) {
    const config = normalizeDeployInput(zoneId, input);
    return this.withZoneMutation(zoneId, () => this.deployConfiguration(config));
  }

  async deployConfiguration(config) {
    const zoneId = config.zoneId;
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
    const accessRecords = records.filter((record) => record.name === config.accessDomain);
    if (accessRecords.length > 1) {
      throw new HttpError(409, `${config.accessDomain} 存在多条解析，请先清理后再执行一键加速`);
    }
    const [existingAccess] = accessRecords;
    if (existingAccess && existingAccess.type !== "CNAME") {
      throw new HttpError(409, "访问域名已有非 CNAME 解析，请先核对并清理冲突记录。");
    }
    assertRestorableCustomHostname(existingHostname);
    const [sslBefore, fallbackBefore] = await Promise.all([
      this.cloudflareClient.get(`zones/${zoneId}/settings/ssl`).then((payload) => {
        if (!payload.result || typeof payload.result.value !== "string" ||
            !["off", "flexible", "full", "strict", "origin_pull"].includes(payload.result.value)) {
          throw new HttpError(502, "Cloudflare SSL 状态返回格式异常，已停止加速部署。");
        }
        return payload.result;
      }),
      this.getFallbackOrigin(zoneId).catch((error) => {
        if (error.statusCode === 404) return { origin: "" };
        throw error;
      }),
    ]);
    const rollback = [];
    let accessRecord, sslSetting, fallbackOrigin, customHostname;
    try {
      if (existingAccess && (!isManagedAccessRecord(existingAccess, config) || existingAccess.proxied !== false)) {
        rollback.push(["DNS", async () => {
          const restored = await this.dnsRecordsService.updateRecord(zoneId, existingAccess.id, existingAccess, {
            expectedRecord: {
              type: "CNAME",
              name: config.accessDomain,
              content: config.optimizedDomain,
              ttl: 1,
              proxied: false,
              comment: accessDomainComment,
            },
            unchangedRecord: existingAccess,
          });
          if (restored.id !== existingAccess.id || restored.proxied !== existingAccess.proxied ||
              restored.ttl !== existingAccess.ttl || restored.comment !== existingAccess.comment ||
              ["type", "name", "content"].some((key) => restored[key].toLowerCase() !== existingAccess[key].toLowerCase())) {
            throw new HttpError(502, "Cloudflare DNS 记录恢复结果未确认。");
          }
        }]);
      }
      if (!existingAccess) {
        rollback.push(["DNS", () => this.removeCreatedAccessDnsRecord(config, accessRecord)]);
      }
      accessRecord = await this.ensureAccessDnsRecord(config, existingAccess);
      if (sslBefore.value !== "strict") {
        rollback.push(["SSL", async () => {
          const result = (await this.cloudflareClient.patch(
            `zones/${zoneId}/settings/ssl`,
            { value: sslBefore.value }
          ))?.result;
          if (!result || typeof result !== "object" || Array.isArray(result) ||
              result.value !== sslBefore.value || (Object.hasOwn(result, "id") && result.id !== "ssl")) {
            throw new HttpError(502, "Cloudflare SSL 恢复结果未确认。");
          }
        }]);
      }
      sslSetting = await this.setStrictSsl(config);
      if (fallbackBefore.origin !== config.fallbackOrigin) {
        rollback.push(["SaaS 回退源", async () => {
          if (fallbackBefore.origin) {
            const result = (await this.cloudflareClient.put(
              `zones/${zoneId}/custom_hostnames/fallback_origin`,
              { origin: fallbackBefore.origin }
            ))?.result;
            if (!result || typeof result !== "object" || Array.isArray(result) ||
                result.origin !== fallbackBefore.origin) {
              throw new HttpError(502, "Cloudflare SaaS 回退源恢复结果未确认。");
            }
          } else {
            await this.cloudflareClient.deleteAny(`zones/${zoneId}/custom_hostnames/fallback_origin`).catch((error) => {
              if (error.statusCode !== 404) throw error;
            });
          }
        }]);
      }
      fallbackOrigin = await this.setFallbackOrigin(config);
      const hostnameWrite = { id: existingHostname?.id || "", configuration: customHostnameUpdateBody(config, existingHostname) };
      rollback.push(["SaaS 自定义主机名", () => this.restoreCustomHostname(config, existingHostname, hostnameWrite)]);
      customHostname = await this.ensureCustomHostname(config, existingHostname, hostnameWrite);
    } catch (error) {
      const failures = [];
      for (const [label, restore] of rollback.reverse()) {
        try { await restore(); } catch (restoreError) { failures.push(label + "：" + restoreError.message); }
      }
      if (failures.length) {
        throw new HttpError(error.statusCode || 502, error.message + "；以下配置恢复失败，请核对：" + failures.join("；"));
      }
      throw error;
    }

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
    return this.withZoneMutation(zoneId, () => this.deleteDomainResources(zoneId, hostname));
  }

  async deleteDomainResources(zoneId, hostname) {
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
      const payload = await this.cloudflareClient.deleteAny(
        `zones/${zoneId}/custom_hostnames/${customHostname.id}`
      );
      const result = payload?.result;
      if (result && typeof result === "object" && Object.hasOwn(result, "id") && result.id !== customHostname.id) {
        throw new HttpError(502, "Cloudflare 自定义主机名删除结果未确认。");
      }
      deleted.push({ type: "custom_hostname", id: customHostname.id, name: hostname });
    }

    for (const record of records) {
      if (record.name !== hostname || record.comment !== accessDomainComment) {
        continue;
      }

      await this.dnsRecordsService.deleteRecord(zoneId, record.id, { expectedRecord: {
        type: record.type, name: record.name, content: record.content,
        ttl: record.ttl, priority: record.priority, proxied: record.proxied,
        comment: record.comment, tags: record.tags,
      } });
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

  async ensureAccessDnsRecord(config, record) {
    const recordBody = {
      type: "CNAME",
      name: config.accessDomain,
      content: config.optimizedDomain,
      ttl: 1,
      proxied: false,
      comment: accessDomainComment,
    };

    if (record) {
      if (isManagedAccessRecord(record, config) && record.proxied === false) {
        return record;
      }

      const updated = await this.dnsRecordsService.updateRecord(
        config.zoneId,
        record.id,
        recordBody,
        {
          expectedRecord: {
            type: record.type,
            name: record.name,
            content: record.content,
            ttl: record.ttl,
            priority: record.priority,
            proxied: record.proxied,
            comment: record.comment,
            tags: record.tags,
          },
        }
      );
      return confirmAccessDnsRecord(updated, config, record.id);
    }

    const created = await this.dnsRecordsService.createRecord(config.zoneId, recordBody);
    return confirmAccessDnsRecord(created, config);
  }

  async removeCreatedAccessDnsRecord(config, accessRecord) {
    const removeRecord = async (recordId) => {
      const deleted = await this.dnsRecordsService.deleteRecord(config.zoneId, recordId, { expectedRecord: {
        type: "CNAME", name: config.accessDomain, content: config.optimizedDomain,
        ttl: 1, proxied: false, comment: accessDomainComment, tags: accessRecord?.tags || [],
      } });
      if (deleted.id !== recordId) {
        throw new HttpError(502, "Cloudflare DNS 记录删除结果未确认。");
      }
    };
    if (accessRecord?.id) {
      await removeRecord(accessRecord.id);
      return;
    }
    const records = (await this.dnsRecordsService.listRecords(config.zoneId))
      .filter((record) => record.name === config.accessDomain);
    if (records.some((record) => !isManagedAccessRecord(record, config))) {
      throw new HttpError(409, `${config.accessDomain} 的 DNS 已发生变化，无法确认待清理的记录`);
    }
    for (const record of records) {
      await removeRecord(record.id);
    }
  }

  async restoreCustomHostname(config, before, written) {
    if (!written?.id) {
      if (await this.findCustomHostname(config.zoneId, config.accessDomain)) {
        throw new HttpError(409, `${config.accessDomain} 的创建结果未确认，无法确认本次创建的主机名 ID，请核对残留配置。`);
      }
      return;
    }
    const path = `zones/${config.zoneId}/custom_hostnames/${written.id}`;
    const current = await this.cloudflareClient.get(path).then((payload) => payload.result).catch((error) => {
      if (error.statusCode === 404) return null;
      throw error;
    });
    if (!current && !before) return;
    if (!current || current.id !== written.id || current.hostname !== config.accessDomain) {
      throw new HttpError(409, `${config.accessDomain} 的自定义主机名已发生变化，无法恢复原配置`);
    }
    const configuration = before ? customHostnameConfiguration(before) : null;
    const currentConfiguration = customHostnameConfiguration(current);
    if (before && sameCustomHostnameConfiguration(currentConfiguration, configuration)) return;
    if (!sameCustomHostnameConfiguration(currentConfiguration, written.configuration)) {
      throw new HttpError(409, `${config.accessDomain} 的自定义主机名已发生变化，无法安全回滚，请核对当前配置。`);
    }
    if (!before) {
      const payload = await this.cloudflareClient.deleteAny(path);
      const result = payload?.result;
      if (result && typeof result === "object" && Object.hasOwn(result, "id") && result.id !== written.id) {
        throw new HttpError(502, "Cloudflare 自定义主机名删除结果未确认。");
      }
      return;
    }
    // Cloudflare 替换整个 settings，恢复 TLS 时保留当前其它设置。
    configuration.ssl.settings = { ...current.ssl?.settings,
      min_tls_version: configuration.ssl.settings.min_tls_version };
    const payload = await this.cloudflareClient.patch(
      path, configuration
    );
    normalizeCustomHostname(payload.result);
    if (payload.result.id !== before.id || payload.result.hostname !== before.hostname ||
        !sameCustomHostnameConfiguration(customHostnameConfiguration(payload.result), configuration)) {
      throw new HttpError(502, "Cloudflare 自定义主机名恢复结果与原配置不一致。");
    }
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
    const result = payload.result;
    if (!result || typeof result !== "object" || Array.isArray(result) || result.value !== "strict" ||
        (Object.hasOwn(result, "id") && result.id !== "ssl")) {
      throw new HttpError(502, "Cloudflare SSL 写入结果未确认，请重新读取后重试。");
    }

    return {
      id: result.id || "ssl",
      value: result.value,
      editable: result.editable !== false,
    };
  }

  async getFallbackOrigin(zoneId) {
    const payload = await this.cloudflareClient.get(
      `zones/${zoneId}/custom_hostnames/fallback_origin`
    );

    if (!payload.result || typeof payload.result !== "object" || Array.isArray(payload.result) ||
        typeof payload.result.origin !== "string") {
      throw new HttpError(502, "Cloudflare SaaS 回退源返回格式异常。");
    }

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
    const result = payload.result;
    if (!result || typeof result !== "object" || Array.isArray(result) || result.origin !== config.fallbackOrigin) {
      throw new HttpError(502, "Cloudflare SaaS 回退源写入结果未确认，请重新读取后重试。");
    }

    return {
      origin: result.origin,
      status: result.status || "configured",
    };
  }

  async ensureCustomHostname(config, existingHostname, written = {}) {
    const body = customHostnameBody(config);
    const confirm = async (result, hostnameId) => {
      const hostname = normalizeCustomHostname(result);
      if (hostname.hostname.toLowerCase() !== config.accessDomain || (hostnameId && hostname.id !== hostnameId)) {
        return confirmCustomHostname(result, config, hostnameId);
      }
      if (result.custom_origin_server === undefined || result.ssl?.method === undefined ||
          result.ssl?.type === undefined || result.ssl?.settings?.min_tls_version === undefined) {
        result = await this.findCustomHostname(config.zoneId, config.accessDomain);
      }
      return confirmCustomHostname(result, config, hostnameId || hostname.id);
    };

    if (existingHostname?.id) {
      const payload = await this.cloudflareClient.patch(
        `zones/${config.zoneId}/custom_hostnames/${existingHostname.id}`,
        customHostnameUpdateBody(config, existingHostname)
      );

      return confirm(payload.result, existingHostname.id);
    }

    const payload = await this.cloudflareClient.post(
      `zones/${config.zoneId}/custom_hostnames`,
      body
    );

    if (typeof payload.result?.id === "string" && /^[a-z\d_-]{1,128}$/i.test(payload.result.id) &&
        payload.result.hostname === config.accessDomain) {
      written.id = payload.result.id;
    }

    return confirm(payload.result);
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
      assertListPageLimit(page);
      const payload = await this.cloudflareClient.get(`zones/${zoneId}/custom_hostnames`, {
        page,
        per_page: 50,
      });

      if (!Array.isArray(payload.result)) {
        throw new HttpError(502, "Cloudflare API 返回自定义主机名格式异常");
      }

      for (const hostname of payload.result) normalizeCustomHostname(hostname);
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
