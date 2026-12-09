import { HttpError } from "../../lib/http-error.js";
import { assertCloudflareId } from "./cloudflare-id.js";
import { assertZoneSettingWrite } from "./zone-setting-write-confirmation.js";
import { ZoneSettingsMutationQueue } from "./zone-settings-mutation-queue.js";

const settingDefinitions = [
  {
    id: "ssl",
    key: "ssl",
    label: "SSL 加密模式",
    fallback: "strict",
    values: new Set(["off", "flexible", "full", "strict", "origin_pull"]),
  },
  {
    id: "always_use_https",
    key: "alwaysUseHttps",
    label: "始终使用 HTTPS",
    fallback: false,
    values: new Set(["on", "off"]),
    toApi(value) {
      return value ? "on" : "off";
    },
    fromApi(value) {
      return value === "on";
    },
  },
  {
    id: "automatic_https_rewrites",
    key: "automaticHttpsRewrites",
    label: "自动 HTTPS 重写",
    fallback: false,
    values: new Set(["on", "off"]),
    toApi(value) {
      return value ? "on" : "off";
    },
    fromApi(value) {
      return value === "on";
    },
  },
  {
    id: "min_tls_version",
    key: "minTlsVersion",
    label: "最低 TLS 版本",
    fallback: "1.2",
    values: new Set(["1.0", "1.1", "1.2", "1.3"]),
  },
  {
    id: "tls_1_3",
    key: "tls13",
    label: "TLS 1.3",
    fallback: true,
    values: new Set(["on", "off", "zrt"]),
    toApi(value) {
      return value === "zrt" ? "zrt" : value ? "on" : "off";
    },
    fromApi(value) {
      return value === "on" || value === "zrt";
    },
  },
  {
    id: "opportunistic_encryption",
    key: "opportunisticEncryption",
    label: "机会性加密",
    fallback: false,
    values: new Set(["on", "off"]),
    toApi(value) {
      return value ? "on" : "off";
    },
    fromApi(value) {
      return value === "on";
    },
  },
  {
    id: "websockets",
    key: "websockets",
    label: "WebSockets",
    fallback: true,
    values: new Set(["on", "off"]),
    toApi(value) {
      return value ? "on" : "off";
    },
    fromApi(value) {
      return value === "on";
    },
  },
  {
    id: "http3",
    key: "http3",
    label: "HTTP/3",
    fallback: true,
    values: new Set(["on", "off"]),
    toApi(value) {
      return value ? "on" : "off";
    },
    fromApi(value) {
      return value === "on";
    },
  },
];

const settingsByKey = new Map(settingDefinitions.map((definition) => [definition.key, definition]));

function normalizeSetting(setting = {}, definition) {
  const apiValue = setting?.value;
  const validValue = definition.fromApi
    ? definition.values.has(apiValue)
    : typeof definition.values.values().next().value === "number"
      ? Number.isFinite(apiValue)
      : typeof apiValue === "string";
  if (!setting || typeof setting !== "object" || Array.isArray(setting) ||
    !Object.hasOwn(setting, "value") || !validValue) {
    throw new HttpError(502, "Cloudflare SSL/TLS 设置返回格式异常，请稍后重试。");
  }

  return {
    id: definition.id,
    key: definition.key,
    label: definition.label,
    value: definition.fromApi ? definition.fromApi(apiValue) : apiValue,
    apiValue,
    editable: setting.editable !== false,
    modifiedOn: setting.modified_on || null,
  };
}

function fallbackSetting(definition) {
  return {
    id: definition.id,
    key: definition.key,
    label: definition.label,
    value: definition.fallback,
    apiValue: definition.toApi ? definition.toApi(definition.fallback) : definition.fallback,
    editable: false,
    modifiedOn: null,
  };
}

function normalizeUpdateInput(input = {}) {
  const updates = [];

  for (const [key, value] of Object.entries(input)) {
    const definition = settingsByKey.get(key);

    if (!definition) {
      continue;
    }

    if (definition.toApi && typeof value !== "boolean" && !(key === "tls13" && value === "zrt")) {
      throw new HttpError(400, `${definition.label}设置值必须是布尔值`);
    }

    const apiValue = definition.toApi ? definition.toApi(value) : String(value || "").trim();

    if (!definition.values.has(apiValue)) {
      throw new HttpError(400, `${definition.label}设置值无效`);
    }

    updates.push({ definition, value: apiValue });
  }

  if (updates.length === 0) {
    throw new HttpError(400, "没有可保存的 SSL/TLS 设置");
  }

  return updates;
}

export class SslSettingsService {
  constructor({ cloudflareClient, zoneSettingsMutationQueue }) {
    this.cloudflareClient = cloudflareClient;
    this.zoneSettingsMutationQueue = zoneSettingsMutationQueue || new ZoneSettingsMutationQueue();
  }

  async getSettings(zoneId) {
    assertCloudflareId(zoneId, "区域 ID");

    const results = await Promise.allSettled(
      settingDefinitions.map(async (definition) => {
        const payload = await this.cloudflareClient.get(`zones/${zoneId}/settings/${definition.id}`);
        return normalizeSetting(payload?.result, definition);
      })
    );
    const rejectedResults = results.filter((result) => result.status === "rejected");

    if (rejectedResults.length === results.length) {
      throw rejectedResults[0].reason;
    }

    const warnings = [];
    const settings = {};

    results.forEach((result, index) => {
      const definition = settingDefinitions[index];

      if (result.status === "fulfilled") {
        settings[definition.key] = result.value;
        return;
      }

      warnings.push(`${definition.label}: ${result.reason.message}`);
      settings[definition.key] = fallbackSetting(definition);
    });

    return { settings, warnings };
  }

  async updateSettings(zoneId, input) {
    assertCloudflareId(zoneId, "区域 ID");
    const updates = normalizeUpdateInput(input);

    return this.zoneSettingsMutationQueue.run(zoneId, async () => {
      const results = await Promise.allSettled(
        updates.map(async ({ definition, value }) => {
          const payload = await this.cloudflareClient.patch(`zones/${zoneId}/settings/${definition.id}`, { value });
          assertZoneSettingWrite(payload?.result, definition.id, value);
        })
      );
      const failure = results.find((result) => result.status === "rejected");

      if (failure) {
        throw failure.reason;
      }

      return this.getSettings(zoneId);
    });
  }
}
