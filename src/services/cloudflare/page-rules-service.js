import { HttpError } from "../../lib/http-error.js";
import { assertListPageLimit } from "./pagination.js";
import { assertCloudflareId } from "./cloudflare-id.js";
import { ZoneRuleMutationQueue } from "./zone-rule-mutation-queue.js";

const pageRuleStatusValues = new Set(["active", "disabled"]);
const cacheLevelValues = new Set([
  "bypass",
  "basic",
  "simplified",
  "aggressive",
  "cache_everything",
]);
const browserCacheTtlValues = new Set([3600, 14400, 86400, 604800]);
const securityLevelValues = new Set(["off", "low", "medium", "high"]);
const sslModeValues = new Set(["off", "flexible", "full", "strict"]);
const forwardingStatusCodes = new Set([301, 302]);
const actionFields = new Map([
  ["cacheLevel", "cache_level"],
  ["browserCacheTtl", "browser_cache_ttl"],
  ["securityLevel", "security_level"],
  ["ssl", "ssl"],
  ["alwaysUseHttps", "always_use_https"],
  ["forwardingType", "forwarding_url"],
  ["forwardingUrl", "forwarding_url"],
]);
const updateFields = new Set(["status", "urlPattern", ...actionFields.keys()]);
const numericUpdateFields = new Set(["browserCacheTtl", "forwardingType"]);

function readActionValue(actions, actionId) {
  return actions.find((action) => action.id === actionId)?.value ?? "";
}

export function normalizePageRule(rule = {}) {
  assertCurrentPageRule(rule, rule?.id);
  const targets = Array.isArray(rule.targets) ? rule.targets : [];
  const actions = Array.isArray(rule.actions) ? rule.actions : [];
  const urlPattern =
    targets.find((target) => target.target === "url")?.constraint?.value || "";
  const forwarding = actions.find((action) => action.id === "forwarding_url");
  const alwaysUseHttps = actions.some((action) => action.id === "always_use_https")
    ? "on"
    : "";

  return {
    id: rule.id || "",
    urlPattern,
    status: pageRuleStatusValues.has(rule.status) ? rule.status : "disabled",
    priority: Number.isFinite(Number(rule.priority)) ? Number(rule.priority) : null,
    targets,
    actions,
    cacheLevel: String(readActionValue(actions, "cache_level") || ""),
    browserCacheTtl: String(readActionValue(actions, "browser_cache_ttl") || ""),
    securityLevel: String(readActionValue(actions, "security_level") || ""),
    ssl: String(readActionValue(actions, "ssl") || ""),
    alwaysUseHttps,
    forwardingType: forwarding?.value?.status_code
      ? String(forwarding.value.status_code)
      : "",
    forwardingUrl: forwarding?.value?.url || "",
    createdOn: rule.created_on || "",
    modifiedOn: rule.modified_on || "",
  };
}

function validateUrlPattern(value) {
  const urlPattern = String(value || "").trim();

  if (!urlPattern || urlPattern.length > 1024) {
    throw new HttpError(400, "URL 模式不能为空，且长度不能超过 1024");
  }

  if (!urlPattern.includes(".")) {
    throw new HttpError(400, "URL 模式至少需要包含域名，例如 *.example.com/*");
  }

  return urlPattern;
}

function validateOptionalValue(input, key, allowedValues, errorMessage) {
  const value = String(input[key] || "").trim();

  if (!value) {
    return "";
  }

  if (!allowedValues.has(value)) {
    throw new HttpError(400, errorMessage);
  }

  return value;
}

function normalizePageRuleInput(input = {}) {
  const urlPattern = validateUrlPattern(input.urlPattern);
  const status = String(input.status || "active").trim();

  if (!pageRuleStatusValues.has(status)) {
    throw new HttpError(400, "页面规则状态无效");
  }

  const forwardingType = String(input.forwardingType || "").trim();
  if (input.alwaysUseHttps !== undefined && typeof input.alwaysUseHttps !== "string") {
    throw new HttpError(400, "始终 HTTPS 设置值无效");
  }
  const alwaysUseHttps = String(input.alwaysUseHttps || "").trim();
  if (!["", "on"].includes(alwaysUseHttps)) {
    throw new HttpError(400, "始终 HTTPS 设置值无效");
  }
  const cacheLevel = validateOptionalValue(
    input,
    "cacheLevel",
    cacheLevelValues,
    "缓存级别无效"
  );
  const securityLevel = validateOptionalValue(
    input,
    "securityLevel",
    securityLevelValues,
    "安全级别无效"
  );
  const ssl = validateOptionalValue(input, "ssl", sslModeValues, "SSL 模式无效");
  const actions = [];

  const browserCacheTtlRaw = String(input.browserCacheTtl || "").trim();
  let browserCacheTtl = "";

  if (browserCacheTtlRaw) {
    browserCacheTtl = Number(browserCacheTtlRaw);

    if (!browserCacheTtlValues.has(browserCacheTtl)) {
      throw new HttpError(400, "浏览器缓存 TTL 无效");
    }
  }

  if (forwardingType) {
    const statusCode = Number(forwardingType);

    if (!forwardingStatusCodes.has(statusCode)) {
      throw new HttpError(400, "URL 转发类型无效");
    }

    if (alwaysUseHttps === "on" || cacheLevel || browserCacheTtl || securityLevel || ssl) {
      throw new HttpError(400, "URL 转发不能与其他页面规则设置同时使用");
    }

    const forwardingUrl = String(input.forwardingUrl || "").trim();

    try {
      const parsedUrl = new URL(forwardingUrl);

      if (!["http:", "https:"].includes(parsedUrl.protocol)) {
        throw new Error("invalid protocol");
      }
    } catch {
      throw new HttpError(400, "目标 URL 必须是有效的 http:// 或 https:// 地址");
    }

    actions.push({
      id: "forwarding_url",
      value: {
        url: forwardingUrl,
        status_code: statusCode,
      },
    });
  } else if (alwaysUseHttps === "on") {
    if (cacheLevel || browserCacheTtl || securityLevel || ssl) {
      throw new HttpError(400, "始终 HTTPS 不能与其他页面规则设置同时使用");
    }

    actions.push({ id: "always_use_https" });
  } else {
    if (cacheLevel) {
      actions.push({ id: "cache_level", value: cacheLevel });
    }

    if (browserCacheTtl) {
      actions.push({ id: "browser_cache_ttl", value: browserCacheTtl });
    }

    if (securityLevel) {
      actions.push({ id: "security_level", value: securityLevel });
    }

    if (ssl) {
      actions.push({ id: "ssl", value: ssl });
    }
  }

  if (actions.length === 0) {
    throw new HttpError(400, "请至少选择一个页面规则设置");
  }

  return {
    targets: [
      {
        target: "url",
        constraint: {
          operator: "matches",
          value: urlPattern,
        },
      },
    ],
    actions,
    status,
  };
}

function normalizePageRuleUpdate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length === 0 || Object.keys(input).some((key) => !updateFields.has(key))) {
    throw new HttpError(400, "请只提交需要修改的页面规则字段");
  }

  const update = {};
  for (const [key, value] of Object.entries(input)) {
    if (numericUpdateFields.has(key) ?
        (typeof value !== "string" && typeof value !== "number") :
        typeof value !== "string") {
      throw new HttpError(400, `${key} 设置值无效`);
    }
    const text = String(value).trim();
    if (key === "status") {
      if (!pageRuleStatusValues.has(text)) throw new HttpError(400, "页面规则状态无效");
      update.status = text;
    } else if (key === "urlPattern") {
      update.urlPattern = validateUrlPattern(text);
    } else if (key === "browserCacheTtl") {
      if (text && !browserCacheTtlValues.has(Number(text))) throw new HttpError(400, "浏览器缓存 TTL 无效");
      update[key] = text ? Number(text) : "";
    } else if (key === "alwaysUseHttps") {
      if (!["", "on"].includes(text)) throw new HttpError(400, "始终 HTTPS 设置值无效");
      update[key] = text;
    } else if (key === "forwardingType") {
      if (text && !forwardingStatusCodes.has(Number(text))) throw new HttpError(400, "URL 转发类型无效");
      update[key] = text ? Number(text) : "";
    } else if (key === "forwardingUrl") {
      update[key] = text;
    } else {
      const values = { cacheLevel: cacheLevelValues, securityLevel: securityLevelValues, ssl: sslModeValues }[key];
      if (text && !values.has(text)) throw new HttpError(400, `${key} 设置值无效`);
      update[key] = text;
    }
  }
  return update;
}

function assertCurrentPageRule(rule, ruleId) {
  const malformed = () => new HttpError(502, "Cloudflare 页面规则详情返回格式异常，已停止修改，请刷新后重试。");
  if (!rule || typeof rule !== "object" || Array.isArray(rule) ||
      typeof rule.id !== "string" || !rule.id.trim() || rule.id !== ruleId ||
      !pageRuleStatusValues.has(rule.status) || !Array.isArray(rule.actions) || !rule.actions.length ||
      !Array.isArray(rule.targets) || !rule.targets.length) throw malformed();
  const names = new Set();
  for (const action of rule.actions) {
    if (!action || typeof action !== "object" || Array.isArray(action) ||
        typeof action.id !== "string" || !action.id || names.has(action.id)) throw malformed();
    names.add(action.id);
  }
  for (const target of rule.targets) {
    if (!target || typeof target !== "object" || Array.isArray(target) ||
        typeof target.target !== "string" || !target.target ||
        !target.constraint || typeof target.constraint !== "object" || Array.isArray(target.constraint) ||
        typeof target.constraint.operator !== "string" || !target.constraint.operator ||
        typeof target.constraint.value !== "string") throw malformed();
  }
}

function mergePageRuleUpdate(update, current) {
  const body = {};
  if (Object.hasOwn(update, "status")) body.status = update.status;
  if (Object.hasOwn(update, "urlPattern")) {
    let changed = false;
    body.targets = current.targets.map((target) => {
      if (changed || target.target !== "url") return target;
      changed = true;
      return { ...target, constraint: { ...target.constraint, value: update.urlPattern } };
    });
    if (!changed) body.targets.push({ target: "url", constraint: { operator: "matches", value: update.urlPattern } });
  }
  if (![...actionFields.keys()].some((key) => Object.hasOwn(update, key))) return body;

  const actions = structuredClone(current.actions);
  const setAction = (id, action) => {
    const index = actions.findIndex((item) => item.id === id);
    if (!action) {
      if (index >= 0) actions.splice(index, 1);
    } else if (index >= 0) {
      actions[index] = { ...actions[index], ...action };
    } else {
      actions.push(action);
    }
  };
  for (const [key, id] of actionFields) {
    if (!Object.hasOwn(update, key) || id === "forwarding_url") continue;
    setAction(id, update[key] === "" ? null : key === "alwaysUseHttps" ? { id } : { id, value: update[key] });
  }
  if (Object.hasOwn(update, "forwardingType") || Object.hasOwn(update, "forwardingUrl")) {
    const currentForwarding = actions.find((action) => action.id === "forwarding_url");
    if (update.forwardingType === "") {
      if (update.forwardingUrl) throw new HttpError(400, "清除 URL 转发时请同时清空目标 URL");
      setAction("forwarding_url", null);
    } else {
      const statusCode = update.forwardingType ?? currentForwarding?.value?.status_code;
      const url = update.forwardingUrl ?? currentForwarding?.value?.url ?? "";
      if (!forwardingStatusCodes.has(statusCode)) throw new HttpError(400, "URL 转发类型无效");
      try {
        if (!["http:", "https:"].includes(new URL(url).protocol)) throw new Error("invalid protocol");
      } catch {
        throw new HttpError(400, "目标 URL 必须是有效的 http:// 或 https:// 地址");
      }
      setAction("forwarding_url", { id: "forwarding_url", value: { ...currentForwarding?.value, status_code: statusCode, url } });
    }
  }
  if (!actions.length) throw new HttpError(400, "请至少保留一个页面规则设置");
  if (actions.length > 1 && actions.some((action) => ["forwarding_url", "always_use_https"].includes(action.id))) {
    throw new HttpError(400, "URL 转发或始终 HTTPS 与现有设置冲突，请先在 Cloudflare 中核对规则；高级设置已保留。");
  }
  body.actions = actions;
  return body;
}

export class PageRulesService {
  constructor({ cloudflareClient, perPage = 50, zoneRuleMutationQueue }) {
    this.cloudflareClient = cloudflareClient;
    this.perPage = perPage;
    this.mutationLocks = new Map();
    this.zoneRuleMutationQueue = zoneRuleMutationQueue || new ZoneRuleMutationQueue();
  }

  withZoneRuleMutation(zoneId, operation) {
    return this.zoneRuleMutationQueue.run(`page-rules:${zoneId}`, operation);
  }

  async withRuleMutation(zoneId, ruleId, operation) {
    const key = `${zoneId.toLowerCase()}:${ruleId.toLowerCase()}`;
    const previous = this.mutationLocks.get(key);
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    this.mutationLocks.set(key, current);
    if (previous) await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.mutationLocks.get(key) === current) this.mutationLocks.delete(key);
    }
  }

  async listRules(zoneId) {
    assertCloudflareId(zoneId, "区域 ID");

    const rules = [];
    let page = 1;
    let totalPages = 1;

    do {
      assertListPageLimit(page);
      const payload = await this.cloudflareClient.get(`zones/${zoneId}/pagerules`, {
        page,
        per_page: this.perPage,
      });

      if (!Array.isArray(payload.result)) {
        throw new HttpError(502, "Cloudflare 页面规则返回格式异常，请稍后重试。");
      }

      rules.push(...payload.result.map(normalizePageRule));

      const pageCount = Number(payload.result_info?.total_pages);
      const totalCount = Number(payload.result_info?.total_count);
      totalPages = Number.isFinite(pageCount)
        ? Math.max(1, pageCount)
        : Number.isFinite(totalCount)
          ? Math.max(1, Math.ceil(totalCount / this.perPage))
          : page;
      page += 1;
    } while (page <= totalPages);

    return rules.sort((left, right) => (left.priority ?? 0) - (right.priority ?? 0));
  }

  async createRule(zoneId, input) {
    assertCloudflareId(zoneId, "区域 ID");
    const body = normalizePageRuleInput(input);
    return this.withZoneRuleMutation(zoneId, async () => {
      const payload = await this.cloudflareClient.post(
        `zones/${zoneId}/pagerules`,
        body
      );

      return normalizePageRule(payload.result || {});
    });
  }

  async updateRule(zoneId, ruleId, input) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareId(ruleId, "页面规则 ID");
    const update = normalizePageRuleUpdate(input);
    return this.withZoneRuleMutation(zoneId, () => this.withRuleMutation(zoneId, ruleId, async () => {
      const path = `zones/${zoneId}/pagerules/${ruleId}`;
      let body = { status: update.status };
      if (Object.keys(update).some((key) => key !== "status")) {
        const latest = await this.cloudflareClient.get(path);
        assertCurrentPageRule(latest.result, ruleId);
        body = mergePageRuleUpdate(update, latest.result);
      }
      const payload = await this.cloudflareClient.patch(path, body);
      assertCurrentPageRule(payload.result, ruleId);
      return normalizePageRule(payload.result);
    }));
  }

  async deleteRule(zoneId, ruleId) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareId(ruleId, "页面规则 ID");
    return this.withZoneRuleMutation(zoneId, () => this.withRuleMutation(zoneId, ruleId, async () => {
      const payload = await this.cloudflareClient.delete(`zones/${zoneId}/pagerules/${ruleId}`);
      if (payload?.result && typeof payload.result === "object" && Object.hasOwn(payload.result, "id") &&
          payload.result.id !== ruleId) {
        throw new HttpError(502, "Cloudflare 页面规则删除结果未确认。");
      }

      return { id: ruleId };
    }));
  }
}
