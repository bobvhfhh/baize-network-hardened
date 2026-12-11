import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { HttpError } from "../../lib/http-error.js";
import { assertCloudflareId, assertCloudflareResourceId } from "./cloudflare-id.js";
import { ZoneRuleMutationQueue } from "./zone-rule-mutation-queue.js";
import { assertListPageLimit } from "./pagination.js";

const firewallActions = new Set([
  "block",
  "allow",
  "challenge",
  "managed_challenge",
  "js_challenge",
  "log",
]);
const firewallRuleTypes = new Set(["ip", "country", "asn", "custom", "expression"]);
const rulesetPhases = new Set(["http_request_firewall_custom", "http_ratelimit"]);
const rulesetActions = new Set([
  "block",
  "challenge",
  "managed_challenge",
  "js_challenge",
  "log",
  "skip",
  "execute",
]);

function quoteExpressionValue(value) {
  return JSON.stringify(value);
}

export function normalizeFirewallRule(rule) {
  if (!rule || typeof rule !== "object" || Array.isArray(rule) || !hasResourceId(rule.id) ||
      typeof rule.action !== "string" || !rule.action ||
      !rule.filter || typeof rule.filter !== "object" || Array.isArray(rule.filter) ||
      typeof rule.filter.expression !== "string" || !rule.filter.expression.trim()) {
    throw new HttpError(502, "Cloudflare 防火墙规则返回格式异常，请刷新后重试。");
  }
  const filter = rule.filter || {};

  return {
    id: rule.id,
    action: rule.action || "block",
    description: rule.description || filter.description || "",
    filterDescription: filter.description || "",
    expression: filter.expression || "",
    filterId: filter.id || "",
    paused: Boolean(rule.paused || filter.paused),
    priority: rule.priority ?? null,
    ref: rule.ref || filter.ref || "",
    createdOn: rule.created_on || filter.created_on || "",
    modifiedOn: rule.modified_on || filter.modified_on || "",
  };
}

function normalizeRulesetRule(rule = {}, ruleset = {}) {
  if (!rule || typeof rule !== "object" || Array.isArray(rule) || !hasResourceId(rule.id) ||
      typeof rule.action !== "string" || !rule.action ||
      typeof rule.expression !== "string" || !rule.expression.trim()) {
    throw new HttpError(502, "Cloudflare Ruleset 规则返回格式异常，请刷新后重试。");
  }
  return {
    id: rule.id || "",
    rulesetId: ruleset.id || rule.ruleset_id || "",
    phase: ruleset.phase || "",
    action: rule.action || "block",
    description: rule.description || rule.ref || "",
    expression: rule.expression || "",
    enabled: rule.enabled !== false,
    ref: rule.ref || "",
    lastUpdated: rule.last_updated || "",
    version: rule.version || "",
    actionParameters: rule.action_parameters || null,
    ratelimit: rule.ratelimit || null,
  };
}

function normalizeRuleset(ruleset = {}, phase = "") {
  const rules = Array.isArray(ruleset.rules) ? ruleset.rules : [];

  return {
    id: ruleset.id || "",
    name: ruleset.name || (phase === "http_ratelimit" ? "Rate limiting rules" : "Custom WAF rules"),
    phase: ruleset.phase || phase,
    kind: ruleset.kind || "zone",
    version: ruleset.version || "",
    lastUpdated: ruleset.last_updated || "",
    rules: rules.map((rule) => normalizeRulesetRule(rule, { ...ruleset, phase: ruleset.phase || phase })),
  };
}

function normalizeRulesetPhase(input = {}) {
  const phase = String(input.phase || "http_request_firewall_custom").trim();

  if (!rulesetPhases.has(phase)) {
    throw new HttpError(400, "Ruleset 阶段无效");
  }

  return phase;
}

function rateInteger(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) ? value : NaN;
}

function hasResourceId(value) {
  if (typeof value !== "string") return false;
  try {
    assertCloudflareResourceId(value, "ID");
    return true;
  } catch {
    return false;
  }
}

function writtenRulesetRule(result, phase, rulesetId, matches) {
  const rules = Array.isArray(result?.rules) ? result.rules.filter(matches) : [];
  if (!hasResourceId(result?.id) || (rulesetId && result.id !== rulesetId) ||
      (result.phase && result.phase !== phase) || rules.length !== 1 || !hasResourceId(rules[0]?.id)) {
    throw new HttpError(502, "Cloudflare 已接受写入，但无法核对返回的规则；请先刷新规则列表，再决定是否重试。");
  }
  return normalizeRulesetRule(rules[0], { id: result.id, phase });
}

function normalizeRulesetRuleInput(input = {}, phase = "http_request_firewall_custom") {
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw new HttpError(400, "Ruleset 启用状态必须是布尔值");
  }

  const action = String(input.action || "block").trim();
  const expression = String(input.expression || input.target || "").trim();
  const description = String(input.description || "").trim();
  const enabled = input.enabled === undefined ? true : Boolean(input.enabled);
  const body = { action, expression, description, enabled };

  if (!rulesetActions.has(action)) {
    throw new HttpError(400, "Ruleset 动作无效");
  }

  if (!expression || expression.length > 4096) {
    throw new HttpError(400, "Ruleset 表达式不能为空，且长度不能超过 4096");
  }

  if (!description || description.length > 500) {
    throw new HttpError(400, "Ruleset 描述不能为空，且长度不能超过 500");
  }

  if (phase === "http_ratelimit") {
    const requestsPerPeriod = rateInteger(input.requestsPerPeriod, 60);
    const period = rateInteger(input.period, 60);
    const mitigationTimeout = rateInteger(input.mitigationTimeout, 600);

    if (!Number.isInteger(requestsPerPeriod) || requestsPerPeriod < 1) {
      throw new HttpError(400, "速率限制请求数必须是正整数");
    }

    if (![10, 60].includes(period)) {
      throw new HttpError(400, "速率限制统计周期只能是 10 或 60 秒");
    }

    if (!Number.isInteger(mitigationTimeout) || mitigationTimeout < 0) {
      throw new HttpError(400, "速率限制缓解时长必须是非负整数");
    }

    body.ratelimit = {
      characteristics: ["cf.colo.id", "ip.src"],
      period,
      requests_per_period: requestsPerPeriod,
      mitigation_timeout: mitigationTimeout,
    };
  }

  return body;
}

function buildExpression(type, target) {
  if (type === "ip") {
    if (!isIP(target)) {
      throw new HttpError(400, "IP 地址格式无效");
    }

    return `ip.src eq ${target}`;
  }

  if (type === "country") {
    const country = target.toUpperCase();

    if (!/^[A-Z]{2}$/.test(country)) {
      throw new HttpError(400, "国家/地区代码必须是 2 位字母，例如 CN、US");
    }

    return `ip.geoip.country eq ${quoteExpressionValue(country)}`;
  }

  if (type === "asn") {
    const asn = Number(target);

    if (!Number.isInteger(asn) || asn < 1 || asn > 4_294_967_295) {
      throw new HttpError(400, "ASN 必须是有效的正整数");
    }

    return `ip.geoip.asnum eq ${asn}`;
  }

  return target;
}

function normalizeInput(input = {}, { defaultPaused = false } = {}) {
  if (input.paused !== undefined && typeof input.paused !== "boolean") {
    throw new HttpError(400, "防火墙暂停状态必须是布尔值");
  }

  const type = String(input.type || "").trim();
  const action = String(input.action || "").trim();
  const target = String(input.target || "").trim();
  const description = String(input.description || "").trim();
  const expression = String(input.expression || "").trim();
  const isCustomExpression = type === "custom" || type === "expression";
  const condition = isCustomExpression ? expression || target : target;

  if (!firewallRuleTypes.has(type)) {
    throw new HttpError(400, "防火墙规则类型无效");
  }

  if (!firewallActions.has(action)) {
    throw new HttpError(400, "防火墙动作无效");
  }

  if (!condition || condition.length > 4096) {
    throw new HttpError(400, "规则条件不能为空，且长度不能超过 4096");
  }

  const ruleExpression = isCustomExpression ? condition : buildExpression(type, condition);
  const ruleDescription =
    description || (isCustomExpression ? "面板自定义表达式规则" : `面板规则: ${type} ${condition}`);

  if (ruleDescription.length > 500) {
    throw new HttpError(400, "规则描述长度不能超过 500");
  }

  const paused =
    typeof input.paused === "boolean" ? input.paused : Boolean(defaultPaused);

  return {
    action,
    description: ruleDescription,
    filter: {
      description: ruleDescription,
      expression: ruleExpression,
      paused,
    },
    paused,
  };
}

function normalizeCreateInput(input = {}) {
  return normalizeInput(input, { defaultPaused: false });
}

function normalizeUpdateInput(input = {}) {
  const normalized = normalizeInput(input, { defaultPaused: input.paused });
  const filterId = String(input.filterId || "").trim();

  if (filterId) {
    assertCloudflareId(filterId, "防火墙过滤器 ID");
    normalized.filter.id = filterId;
  }

  return normalized;
}

export class FirewallRulesService {
  constructor({ cloudflareClient, perPage = 50, zoneRuleMutationQueue }) {
    this.cloudflareClient = cloudflareClient;
    this.perPage = perPage;
    this.zoneRuleMutationQueue = zoneRuleMutationQueue || new ZoneRuleMutationQueue();
  }

  withZoneRuleMutation(zoneId, kind, operation) {
    return this.zoneRuleMutationQueue.run(`${kind}:${zoneId}`, operation);
  }

  async listRules(zoneId) {
    assertCloudflareId(zoneId, "区域 ID");

    const rules = [];
    let page = 1;
    let totalPages = 1;

    do {
      assertListPageLimit(page);
      const payload = await this.cloudflareClient.get(`zones/${zoneId}/firewall/rules`, {
        page,
        per_page: this.perPage,
      });

      if (!Array.isArray(payload.result)) {
        throw new HttpError(502, "Cloudflare 防火墙规则返回格式异常，请稍后重试。");
      }

      rules.push(...payload.result.map(normalizeFirewallRule));

      const totalCount = Number(payload.result_info?.total_count);
      totalPages = Number.isFinite(totalCount)
        ? Math.max(1, Math.ceil(totalCount / this.perPage))
        : page;
      page += 1;
    } while (page <= totalPages);

    return rules;
  }

  async createRule(zoneId, input) {
    assertCloudflareId(zoneId, "区域 ID");
    const body = normalizeCreateInput(input);
    return this.withZoneRuleMutation(zoneId, "firewall", async () => {
      const payload = await this.cloudflareClient.post(
        `zones/${zoneId}/firewall/rules`,
        body
      );
      const result = Array.isArray(payload.result) ? payload.result[0] : payload.result;

      return normalizeFirewallRule(result || {});
    });
  }

  async updateRule(zoneId, ruleId, input) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareId(ruleId, "防火墙规则 ID");
    const body = normalizeUpdateInput(input);
    return this.withZoneRuleMutation(zoneId, "firewall", async () => {
      const payload = await this.cloudflareClient.patch(
        `zones/${zoneId}/firewall/rules/${ruleId}`,
        body
      );
      const result = Array.isArray(payload.result) ? payload.result[0] : payload.result;

      return normalizeFirewallRule(result || {});
    });
  }

  async deleteRule(zoneId, ruleId) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareId(ruleId, "防火墙规则 ID");
    return this.withZoneRuleMutation(zoneId, "firewall", async () => {
      const payload = await this.cloudflareClient.delete(
        `zones/${zoneId}/firewall/rules/${ruleId}`
      );

      if (payload?.result && typeof payload.result === "object" && Object.hasOwn(payload.result, "id") &&
          payload.result.id !== ruleId) {
        throw new HttpError(502, "Cloudflare 防火墙规则删除结果未确认。");
      }

      return { id: ruleId };
    });
  }

  async getRulesetState(zoneId) {
    assertCloudflareId(zoneId, "区域 ID");
    const phases = ["http_request_firewall_custom", "http_ratelimit"];
    const results = await Promise.allSettled(
      phases.map((phase) => this.getRulesetEntrypoint(zoneId, phase))
    );
    const warnings = [];
    const rulesets = {};

    results.forEach((result, index) => {
      const phase = phases[index];

      if (result.status === "fulfilled") {
        rulesets[phase] = result.value;
        return;
      }

      if (result.reason?.statusCode === 404) {
        rulesets[phase] = normalizeRuleset({ phase, rules: [] }, phase);
        return;
      }

      warnings.push(`${phase}: ${result.reason.message}`);
      rulesets[phase] = normalizeRuleset({ phase, rules: [] }, phase);
    });

    return { rulesets, warnings };
  }

  async getRulesetEntrypoint(zoneId, phase) {
    assertCloudflareId(zoneId, "区域 ID");
    const normalizedPhase = normalizeRulesetPhase({ phase });
    const payload = await this.cloudflareClient.get(
      `zones/${zoneId}/rulesets/phases/${normalizedPhase}/entrypoint`
    );

    const result = payload.result;
    if (!hasResourceId(result?.id) || (result.phase && result.phase !== normalizedPhase) || !Array.isArray(result.rules)) {
      throw new HttpError(502, "Cloudflare 阶段入口返回的规则集无效，请刷新后重试。");
    }
    return normalizeRuleset(result, normalizedPhase);
  }

  async createRulesetRule(zoneId, input = {}) {
    assertCloudflareId(zoneId, "区域 ID");
    const phase = normalizeRulesetPhase(input);
    const rule = { ...normalizeRulesetRuleInput(input, phase), ref: randomUUID().replaceAll("-", "") };
    return this.zoneRuleMutationQueue.run(`ruleset:${zoneId}`, async () => {
      const entrypoint = await this.getRulesetEntrypoint(zoneId, phase).catch((error) => {
        if (error.statusCode === 404) {
          return null;
        }

        throw error;
      });
      const payload = entrypoint
        ? await this.cloudflareClient.post(`zones/${zoneId}/rulesets/${entrypoint.id}/rules`, rule)
        : await this.cloudflareClient.post(`zones/${zoneId}/rulesets`, {
            name: phase === "http_ratelimit" ? "Rate limiting rules" : "Custom WAF rules",
            description: "Managed by Cloudflare 优选面板",
            kind: "zone",
            phase,
            rules: [rule],
          });
      return writtenRulesetRule(payload.result, phase, entrypoint?.id, (item) => item?.ref === rule.ref);
    });
  }

  async updateRulesetRule(zoneId, rulesetId, ruleId, input = {}) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareResourceId(rulesetId, "Ruleset ID");
    assertCloudflareResourceId(ruleId, "Ruleset 规则 ID");
    if (typeof input.phase !== "string" || !input.phase.trim()) {
      throw new HttpError(400, "更新 Ruleset 规则时必须提供阶段 phase");
    }
    const phase = normalizeRulesetPhase(input);
    const body = normalizeRulesetRuleInput(input, phase);
    return this.zoneRuleMutationQueue.run(`ruleset:${zoneId}`, async () => {
      const payload = await this.cloudflareClient.patch(
        `zones/${zoneId}/rulesets/${rulesetId}/rules/${ruleId}`,
        body
      );
      return writtenRulesetRule(payload.result, phase, rulesetId, (item) => item?.id === ruleId);
    });
  }

  async deleteRulesetRule(zoneId, rulesetId, ruleId) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareResourceId(rulesetId, "Ruleset ID");
    assertCloudflareResourceId(ruleId, "Ruleset 规则 ID");

    return this.zoneRuleMutationQueue.run(`ruleset:${zoneId}`, async () => {
      const payload = await this.cloudflareClient.delete(
        `zones/${zoneId}/rulesets/${rulesetId}/rules/${ruleId}`
      );

      if (payload?.result && typeof payload.result === "object" && Object.hasOwn(payload.result, "id") &&
          payload.result.id !== rulesetId) {
        throw new HttpError(502, "Cloudflare Ruleset 规则删除结果未确认。");
      }

      return { id: ruleId, rulesetId };
    });
  }
}
