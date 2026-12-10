import { isDeepStrictEqual } from "node:util";
import { Script } from "node:vm";

import { HttpError } from "../../lib/http-error.js";
import { assertCloudflareId, assertCloudflareResourceId } from "./cloudflare-id.js";
import { assertListPageLimit } from "./pagination.js";

const workerNamePattern = /^[a-z0-9-]+$/;
const bindingNamePattern = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const maxWorkerScriptBytes = 1024 * 1024;
const preferredRouteComment = "Worker 优选域名";

export const defaultWorkerScript = `addEventListener('fetch', event => {
  event.respondWith(new Response('Hello World!'));
});`;

function assertWorkerName(value) {
  const workerName = String(value || "").trim();

  if (!workerName || workerName.length > 63 || !workerNamePattern.test(workerName)) {
    throw new HttpError(400, "Worker 名称只能包含小写字母、数字和连字符，长度不能超过 63");
  }

  if (workerName.startsWith("-") || workerName.endsWith("-")) {
    throw new HttpError(400, "Worker 名称不能以连字符开头或结尾");
  }

  return workerName;
}

function assertScriptContent(value) {
  const script = String(value || "").trimEnd();
  const scriptBytes = Buffer.byteLength(script, "utf8");

  if (!script) {
    throw new HttpError(400, "Worker 脚本代码不能为空");
  }

  if (scriptBytes > maxWorkerScriptBytes) {
    throw new HttpError(413, "Worker 脚本代码不能超过 1MB");
  }

  if (/^\s*--[^\r\n]+\r?\ncontent-(?:disposition|type|transfer-encoding):/i.test(script)) {
    throw new HttpError(400, "不能将多文件 MIME 内容作为 JavaScript 上传，请使用 Wrangler 等支持多文件的工具处理。");
  }

  return script;
}

function normalizeAccount(account = {}) {
  assertWorkerResource(account, account?.id);
  return {
    id: account.id || "",
    name: account.name || account.id || "Cloudflare Account",
    type: account.type || "",
  };
}

function normalizeWorker(worker = {}) {
  assertWorkerResource(worker, worker?.id || worker?.name);
  return {
    id: worker.id || worker.name || "",
    name: worker.id || worker.name || "",
    etag: worker.etag || "",
    handlers: Array.isArray(worker.handlers) ? worker.handlers : [],
    compatibilityDate: worker.compatibility_date || "",
    compatibilityFlags: Array.isArray(worker.compatibility_flags)
      ? worker.compatibility_flags
      : [],
    createdOn: worker.created_on || "",
    modifiedOn: worker.modified_on || "",
    usageModel: worker.usage_model || "",
    logpush: Boolean(worker.logpush),
  };
}

function normalizeRoute(route = {}) {
  assertWorkerResource(route, route?.id);
  return {
    id: route.id || "",
    pattern: route.pattern || "",
    script: route.script || "",
  };
}

function sameDnsValue(left, right) {
  return String(left ?? "").trim().toLowerCase() === String(right ?? "").trim().toLowerCase();
}

function matchesPreferredDnsTarget(record, expected) {
  return record?.type === "CNAME" &&
    sameDnsValue(record.name, expected.name) &&
    sameDnsValue(record.content, expected.content) &&
    record.ttl === expected.ttl &&
    record.proxied === expected.proxied &&
    sameDnsValue(record.comment, expected.comment);
}

function samePreferredDnsSnapshot(record, snapshot) {
  return record?.id === snapshot?.id &&
    sameDnsValue(record.type, snapshot.type) &&
    sameDnsValue(record.name, snapshot.name) &&
    sameDnsValue(record.content, snapshot.content) &&
    record.ttl === snapshot.ttl &&
    record.priority === snapshot.priority &&
    record.proxied === snapshot.proxied &&
    sameDnsValue(record.comment, snapshot.comment) &&
    isDeepStrictEqual(record.tags, snapshot.tags);
}

function normalizeDomain(domain = {}) {
  assertWorkerResource(domain, domain?.id);
  return {
    id: domain.id || "",
    certId: domain.cert_id || "",
    environment: domain.environment || "production",
    hostname: domain.hostname || "",
    service: domain.service || "",
    zoneId: domain.zone_id || "",
    zoneName: domain.zone_name || "",
  };
}

function normalizeSubdomainStatus(status) {
  if (!status || typeof status !== "object" || Array.isArray(status) ||
      typeof status.enabled !== "boolean" ||
      (Object.hasOwn(status, "previews_enabled") && typeof status.previews_enabled !== "boolean")) {
    throw new HttpError(502, "Cloudflare Worker 子域状态返回格式异常，请重新读取后再试。");
  }

  return {
    enabled: status.enabled,
    previewsEnabled: Boolean(status.previews_enabled),
  };
}

function normalizeSettings(settings = {}) {
  const bindings = Array.isArray(settings.bindings) ? settings.bindings : [];

  return {
    bindings,
    usageModel: settings.usage_model || "",
    compatibilityDate: settings.compatibility_date || "",
    compatibilityFlags: Array.isArray(settings.compatibility_flags)
      ? settings.compatibility_flags
      : [],
  };
}

function assertCurrentSettings(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new HttpError(502, "Cloudflare Worker settings 返回格式异常，请重新读取后重试。");
  }

  if (settings.bindings !== undefined && !Array.isArray(settings.bindings)) {
    throw new HttpError(502, "Cloudflare Worker bindings 返回格式异常，请重新读取后重试。");
  }

  const bindingNames = new Set();
  for (const binding of settings.bindings || []) {
    if (!binding || typeof binding !== "object" || Array.isArray(binding) ||
      typeof binding.name !== "string" || !binding.name ||
      typeof binding.type !== "string" || !binding.type || bindingNames.has(binding.name)) {
      throw new HttpError(502, "Cloudflare Worker 绑定名称或类型返回格式异常，请重新读取后重试。");
    }
    bindingNames.add(binding.name);
  }

  if (settings.compatibility_flags !== undefined && (
    !Array.isArray(settings.compatibility_flags) ||
    settings.compatibility_flags.some((flag) => typeof flag !== "string")
  )) {
    throw new HttpError(502, "Cloudflare Worker 兼容 flags 返回格式异常，请重新读取后重试。");
  }

  if (settings.compatibility_date !== undefined && (
    typeof settings.compatibility_date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(settings.compatibility_date)
  )) {
    throw new HttpError(502, "Cloudflare Worker 兼容日期返回格式异常，请重新读取后重试。");
  }

  preservedSettingsMetadata(settings);
}

function preservedSettingsMetadata(settings) {
  const metadata = {};
  for (const field of ["cache_options", "limits", "observability", "placement"]) {
    if (settings[field] === undefined) continue;
    if (settings[field] !== null && (typeof settings[field] !== "object" || Array.isArray(settings[field]))) {
      throw new HttpError(502, `Cloudflare Worker ${field} 返回格式异常，请重新读取后重试。`);
    }
    metadata[field] = settings[field];
  }
  for (const field of ["tags", "tail_consumers"]) {
    if (settings[field] === undefined) continue;
    if (settings[field] !== null && (!Array.isArray(settings[field]) || settings[field].some((item) =>
      field === "tags" ? typeof item !== "string" : !item || typeof item !== "object" || Array.isArray(item)))) {
      throw new HttpError(502, `Cloudflare Worker ${field} 返回格式异常，请重新读取后重试。`);
    }
    metadata[field] = settings[field];
  }
  if (settings.logpush !== undefined) {
    if (typeof settings.logpush !== "boolean") {
      throw new HttpError(502, "Cloudflare Worker logpush 返回格式异常，请重新读取后重试。");
    }
    metadata.logpush = settings.logpush;
  }
  if (settings.usage_model !== undefined) {
    if (typeof settings.usage_model !== "string" || !settings.usage_model) {
      throw new HttpError(502, "Cloudflare Worker usage_model 返回格式异常，请重新读取后重试。");
    }
    metadata.usage_model = settings.usage_model;
  }
  if (settings.annotations !== undefined) {
    if (!settings.annotations || typeof settings.annotations !== "object" || Array.isArray(settings.annotations)) {
      throw new HttpError(502, "Cloudflare Worker annotations 返回格式异常，请重新读取后重试。");
    }
    metadata.annotations = {};
    for (const field of ["workers/message", "workers/tag"]) {
      if (settings.annotations[field] === undefined) continue;
      if (typeof settings.annotations[field] !== "string") {
        throw new HttpError(502, "Cloudflare Worker annotations 返回格式异常，请重新读取后重试。");
      }
      metadata.annotations[field] = settings.annotations[field];
    }
  }
  return metadata;
}

function normalizeSecret(secret = {}) {
  assertWorkerResource(secret, secret?.name);
  return {
    name: secret.name || "",
    type: secret.type || "secret_text",
  };
}

function normalizeCronSchedule(schedule = {}) {
  if (!schedule || typeof schedule !== "object" || Array.isArray(schedule) ||
      typeof schedule.cron !== "string" || !schedule.cron.trim() || schedule.cron.length > 100 ||
      [schedule.created_on, schedule.modified_on].some((value) => value != null && typeof value !== "string")) {
    throw new HttpError(502, "Cloudflare Worker Cron 返回格式异常，请重新读取计划后重试。");
  }

  return {
    cron: schedule.cron,
    createdOn: schedule.created_on || "",
    modifiedOn: schedule.modified_on || "",
  };
}

function readCronSchedules(payload) {
  const schedules = Array.isArray(payload?.result)
    ? payload.result
    : payload?.result?.schedules;

  if (!Array.isArray(schedules)) {
    throw new HttpError(502, "Cloudflare Worker Cron 返回格式异常，请重新读取计划后重试。");
  }

  return schedules.map(normalizeCronSchedule);
}

function normalizeDeployment(deployment = {}) {
  assertWorkerResource(deployment, deployment?.id);
  return {
    id: deployment.id || "",
    source: deployment.source || "",
    strategy: deployment.strategy || "",
    createdOn: deployment.created_on || "",
    annotations: deployment.annotations || {},
    authorEmail: deployment.author_email || "",
    versionId: deployment.versions?.[0]?.version_id || deployment.version_id || "",
  };
}

function normalizeQueue(queue = {}) {
  assertWorkerResource(queue, queue?.queue_id || queue?.id);
  return {
    id: queue.queue_id || queue.id || "",
    name: queue.queue_name || queue.name || "",
    createdOn: queue.created_on || "",
    modifiedOn: queue.modified_on || "",
  };
}

function assertWorkerResource(resource, id) {
  if (!resource || typeof resource !== "object" || Array.isArray(resource) ||
      typeof id !== "string" || !id.trim()) {
    throw new HttpError(502, "Cloudflare Worker 资源返回格式异常，请重新读取后重试。");
  }
}

function assertBindingName(value) {
  const name = String(value ?? "");

  if (!bindingNamePattern.test(name)) {
    throw new HttpError(400, "绑定名称区分大小写，只能包含字母、数字和下划线，且必须以字母开头，长度不能超过 64");
  }

  return name;
}

function normalizeBinding(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.name !== "string") {
    throw new HttpError(400, "Worker 绑定必须是包含名称和类型的对象");
  }
  const type = String(input.type || "").trim();
  const name = assertBindingName(input.name);
  const binding = { type, name };

  if (type === "plain_text") {
    const text = String(input.text ?? input.value ?? "");

    if (text.length > 4096) {
      throw new HttpError(400, "环境变量值不能超过 4096 个字符");
    }

    binding.text = text;
    return binding;
  }

  if (type === "secret_text") {
    const text = String(input.text ?? input.value ?? "");

    if (!text) {
      throw new HttpError(400, "Secret 值不能为空");
    }

    binding.text = text;
    return binding;
  }

  if (type === "kv_namespace") {
    const namespaceId = String(input.namespaceId ?? input.namespace_id ?? "").trim();
    assertCloudflareResourceId(namespaceId, "KV 命名空间 ID");
    binding.namespace_id = namespaceId;
    return binding;
  }

  if (type === "d1") {
    const databaseId = String(input.databaseId ?? input.id ?? "").trim();
    assertCloudflareResourceId(databaseId, "D1 数据库 ID");
    binding.id = databaseId;
    return binding;
  }

  if (type === "r2_bucket") {
    const bucketName = String(input.bucketName || input.bucket_name || "").trim();

    if (!bucketName) {
      throw new HttpError(400, "R2 存储桶名称不能为空");
    }

    binding.bucket_name = bucketName;
    return binding;
  }

  if (type === "queue") {
    const queueName = String(input.queueName || input.queue_name || "").trim();

    if (!queueName) {
      throw new HttpError(400, "Queue 名称不能为空");
    }

    binding.queue_name = queueName;
    return binding;
  }

  if (type === "service") {
    const service = String(input.service || "").trim();

    if (!service) {
      throw new HttpError(400, "Service Binding 目标 Worker 不能为空");
    }

    binding.service = service;
    binding.environment = String(input.environment || "production").trim() || "production";
    return binding;
  }

  throw new HttpError(400, "绑定类型无效");
}

function normalizeSettingsInput(input = {}, currentSettings = {}) {
  const body = {
    ...(currentSettings.preservedMetadata || {}),
    ...(currentSettings.compatibilityDate ? { compatibility_date: currentSettings.compatibilityDate } : {}),
    ...(currentSettings.compatibilityFlags ? { compatibility_flags: currentSettings.compatibilityFlags } : {}),
  };
  const currentBindings = new Map((currentSettings.bindings || []).map((binding) => [binding.name, binding]));

  if (input.compatibilityDate !== undefined) {
    const compatibilityDate = String(input.compatibilityDate || "").trim();

    if (compatibilityDate && !/^\d{4}-\d{2}-\d{2}$/.test(compatibilityDate)) {
      throw new HttpError(400, "兼容日期格式应为 YYYY-MM-DD");
    }

    body.compatibility_date = compatibilityDate;
  }

  if (input.compatibilityFlags !== undefined) {
    const flags = Array.isArray(input.compatibilityFlags)
      ? input.compatibilityFlags
      : String(input.compatibilityFlags || "").split(/[\s,，]+/);
    body.compatibility_flags = flags
      .map((flag) => String(flag || "").trim())
      .filter(Boolean);
  }

  if (input.usageModel !== undefined) {
    const usageModel = String(input.usageModel || "").trim();

    if (usageModel) {
      body.usage_model = usageModel;
    }
  }

  if (input.binding !== undefined && input.bindings !== undefined) {
    throw new HttpError(400, "单项绑定与完整绑定列表不能同时提交");
  }

  const requestedBindings = input.binding === undefined
    ? input.bindings
    : [input.binding, ...[...currentBindings.keys()]
      .filter((name) => name !== input.binding?.name)
      .map((name) => ({ name, type: "inherit" }))];

  if (requestedBindings !== undefined) {
    if (!Array.isArray(requestedBindings)) {
      throw new HttpError(400, "绑定配置必须是数组");
    }

    const seenNames = new Set();
    body.bindings = requestedBindings.map((binding) => {
      if (!binding || typeof binding !== "object" || Array.isArray(binding) ||
        typeof binding.name !== "string" || !binding.name || seenNames.has(binding.name)) {
        throw new HttpError(400, "Worker 绑定必须包含不重复的字符串名称");
      }
      seenNames.add(binding.name);
      const current = currentBindings.get(binding.name);
      if (binding.type === "inherit") {
        if (!current || Object.keys(binding).some((field) => field !== "name" && field !== "type")) {
          throw new HttpError(400, "只能按原名称继承当前 Worker 已有的绑定");
        }
        return { name: binding.name, type: "inherit" };
      }
      if (current && isDeepStrictEqual(binding, current)) {
        return { name: binding.name, type: "inherit" };
      }
      return normalizeBinding(binding);
    });
  } else if (Array.isArray(currentSettings.bindings)) {
    body.bindings = currentSettings.bindings.map(({ name }) => ({ name, type: "inherit" }));
  }

  if (Object.keys(body).length === 0) {
    throw new HttpError(400, "没有可保存的 Worker 设置");
  }

  return body;
}

function normalizeCronInput(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "Cron Triggers 配置必须是对象");
  }

  const values = Object.hasOwn(input, "schedules")
    ? input.schedules
    : Object.hasOwn(input, "cron") ? [input] : null;

  if (!Array.isArray(values)) {
    throw new HttpError(400, "Cron Triggers 必须提供 schedules 数组");
  }

  const schedules = values
    .map((item) => {
      const cron = typeof item === "string"
        ? item
        : item && typeof item === "object" && !Array.isArray(item) ? item.cron : undefined;

      if (typeof cron !== "string") {
        throw new HttpError(400, "Cron 表达式必须是字符串");
      }

      return cron.trim();
    })
    .filter(Boolean);

  if (schedules.length > 10) {
    throw new HttpError(400, "Cron Triggers 最多配置 10 条");
  }

  return schedules.map((cron) => {
    if (cron.length > 100) {
      throw new HttpError(400, "Cron 表达式过长");
    }

    return { cron };
  });
}

function hasModuleSyntax(script) {
  try {
    // Compile only: uploaded source must never execute in the panel process.
    new Script(script);
    return false;
  } catch (error) {
    if (error instanceof SyntaxError) {
      return true;
    }

    throw error;
  }
}

function currentCompatibilityDate() {
  return new Date().toISOString().slice(0, 10);
}

function buildWorkerUploadForm(script, { compatibilityDate, compatibilityFlags, keepBindings, keepAssets, preservedMetadata }) {
  const formData = new FormData();
  const isModule = hasModuleSyntax(script);
  const scriptPartName = isModule ? "worker.js" : "script";
  const metadata = {
    ...preservedMetadata,
    ...(isModule ? { main_module: scriptPartName } : { body_part: scriptPartName }),
    ...(compatibilityDate ? { compatibility_date: compatibilityDate } : {}),
    compatibility_flags: compatibilityFlags,
    keep_bindings: keepBindings,
    ...(keepAssets ? { keep_assets: true } : {}),
  };

  formData.append(
    "metadata",
    new Blob([JSON.stringify(metadata)], { type: "application/json" }),
    "metadata.json"
  );
  formData.append(
    scriptPartName,
    new Blob([script], { type: isModule ? "application/javascript+module" : "application/javascript" }),
    scriptPartName
  );

  return formData;
}

function normalizeZoneScopedHostname(value, zoneName, { allowPath = false } = {}) {
  const normalizedZoneName = String(zoneName || "").trim().toLowerCase();
  let input = String(value || "").trim();

  if (!normalizedZoneName) {
    throw new HttpError(400, "缺少域名区域名称");
  }

  input = input.replace(/^https?:\/\//i, "").split(/[?#]/)[0].replace(/^\/+/, "");

  if (!input) {
    throw new HttpError(400, allowPath ? "路由模式不能为空" : "自定义域不能为空");
  }

  let host = input;
  let path = "";
  const slashIndex = input.indexOf("/");

  if (slashIndex >= 0) {
    host = input.slice(0, slashIndex);
    path = input.slice(slashIndex);
  }

  host = host.trim().replace(/\.$/, "").toLowerCase();

  if (!host.includes(".")) {
    host = `${host}.${normalizedZoneName}`;
  }

  const hostForZoneCheck = host.startsWith("*.") ? host.slice(2) : host;

  if (hostForZoneCheck !== normalizedZoneName && !hostForZoneCheck.endsWith(`.${normalizedZoneName}`)) {
    throw new HttpError(400, `域名必须属于所选区域 ${normalizedZoneName}`);
  }

  if (!allowPath) {
    return host;
  }

  if (!path) {
    path = "/*";
  } else if (!path.startsWith("/")) {
    path = `/${path}`;
  } else if (path === "/") {
    path = "/*";
  }

  return `${host}${path}`;
}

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

function splitRoutePattern(pattern) {
  const slashIndex = pattern.indexOf("/");

  if (slashIndex < 0) {
    return { hostname: pattern, path: "/*" };
  }

  return {
    hostname: pattern.slice(0, slashIndex),
    path: pattern.slice(slashIndex),
  };
}

export class WorkersService {
  constructor({ cloudflareClient, dnsRecordsService, perPage = 50 }) {
    this.cloudflareClient = cloudflareClient;
    this.dnsRecordsService = dnsRecordsService;
    this.perPage = perPage;
    this.workerMutationLocks = new Map();
    this.routeMutationLocks = new Map();
  }

  async withRouteMutation(zoneId, operation) {
    const key = String(zoneId).toLowerCase();
    const previous = this.routeMutationLocks.get(key);
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    this.routeMutationLocks.set(key, current);
    if (previous) await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.routeMutationLocks.get(key) === current) {
        this.routeMutationLocks.delete(key);
      }
    }
  }

  async withWorkerMutation(accountId, workerName, operation) {
    const key = `${accountId.toLowerCase()}:${workerName}`;
    const previous = this.workerMutationLocks.get(key);
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    this.workerMutationLocks.set(key, current);

    if (previous) await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.workerMutationLocks.get(key) === current) {
        this.workerMutationLocks.delete(key);
      }
    }
  }

  async listAccounts() {
    const accounts = [];
    let page = 1;
    let totalPages = 1;

    do {
      assertListPageLimit(page);
      const payload = await this.cloudflareClient.get("accounts", {
        page,
        per_page: this.perPage,
        direction: "asc",
      });

      if (!Array.isArray(payload.result)) {
        throw new HttpError(502, "Cloudflare 账号列表返回格式异常，请稍后重试。");
      }

      accounts.push(...payload.result.map(normalizeAccount));

      const reportedTotalPages = Number(payload.result_info?.total_pages);
      totalPages =
        Number.isFinite(reportedTotalPages) && reportedTotalPages >= page
          ? reportedTotalPages
          : page;
      page += 1;
    } while (page <= totalPages);

    return accounts;
  }

  async resolveAccountId(accountId = "") {
    const requestedAccountId = String(accountId || "").trim();
    const accounts = await this.listAccounts();

    if (requestedAccountId) {
      assertCloudflareId(requestedAccountId, "账号 ID");

      if (!accounts.some((account) => account.id === requestedAccountId)) {
        throw new HttpError(404, "当前凭据无权访问该 Cloudflare 账号");
      }

      return { accountId: requestedAccountId, accounts };
    }

    if (!accounts[0]?.id) {
      throw new HttpError(404, "当前账号下没有可用 Cloudflare Account");
    }

    return { accountId: accounts[0].id, accounts };
  }

  async listWorkers(accountId = "") {
    const warnings = [];
    const resolved = await this.resolveAccountId(accountId);
    const payload = await this.cloudflareClient.get(
      `accounts/${resolved.accountId}/workers/scripts`
    );

    if (!Array.isArray(payload.result)) {
      throw new HttpError(502, "Cloudflare Workers 列表返回格式异常，请稍后重试。");
    }

    const domains = await this.listDomains(resolved.accountId).catch((error) => {
      warnings.push(error.message);
      return [];
    });

    return {
      accounts: resolved.accounts,
      accountId: resolved.accountId,
      workers: payload.result.map(normalizeWorker),
      domains,
      warnings,
    };
  }

  async getWorker(scriptName, accountId = "") {
    const workerName = assertWorkerName(scriptName);
    const warnings = [];
    const resolved = await this.resolveAccountId(accountId);
    const [script, subdomain, settings, domains, schedules, deployments, secrets, queues] = await Promise.all([
      this.cloudflareClient.getText(
        `accounts/${resolved.accountId}/workers/scripts/${workerName}`,
        {},
        { accept: "application/javascript" }
      ),
      this.getSubdomainStatus(resolved.accountId, workerName).catch((error) => {
        warnings.push(error.message);
        return null;
      }),
      this.getSettings(resolved.accountId, workerName).catch((error) => {
        warnings.push(error.message);
        return null;
      }),
      this.listDomains(resolved.accountId, { service: workerName }).catch((error) => {
        warnings.push(error.message);
        return [];
      }),
      this.listSchedules(resolved.accountId, workerName).catch((error) => {
        warnings.push(error.message);
        return null;
      }),
      this.listDeployments(resolved.accountId, workerName).catch((error) => {
        warnings.push(error.message);
        return [];
      }),
      this.listSecrets(resolved.accountId, workerName).catch((error) => {
        warnings.push(error.message);
        return [];
      }),
      this.listQueues(resolved.accountId).catch((error) => {
        warnings.push(error.message);
        return [];
      }),
    ]);

    return {
      accountId: resolved.accountId,
      accounts: resolved.accounts,
      worker: { id: workerName, name: workerName },
      script,
      subdomain,
      settings,
      domains,
      schedules,
      deployments,
      secrets,
      queues,
      warnings,
    };
  }

  async createWorker(accountId, scriptName, input = {}) {
    return this.uploadWorker(accountId, scriptName, input, { createOnly: true });
  }

  async uploadWorker(accountId, scriptName, input = {}, { createOnly = false } = {}) {
    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(scriptName);
    const script = assertScriptContent(input.script ?? (createOnly ? defaultWorkerScript : ""));
    return this.withWorkerMutation(resolved.accountId, workerName, async () => {
      const currentSettings = await this.getSettings(resolved.accountId, workerName, { strict: true }).catch((error) => {
        if (createOnly && error.statusCode === 404) {
          return null;
        }

        throw error;
      });
      if (createOnly && currentSettings) {
        throw new HttpError(409, "同名 Worker 已存在，请更换名称；修改现有脚本请使用编辑功能。");
      }
      const requestedCompatibilityDate = String(input.compatibilityDate ?? "").trim();

      if (requestedCompatibilityDate && !/^\d{4}-\d{2}-\d{2}$/.test(requestedCompatibilityDate)) {
        throw new HttpError(400, "兼容日期格式应为 YYYY-MM-DD");
      }

      const keepBindings = [...new Set((currentSettings?.bindings || []).map((binding) => binding.type))];
      const formData = buildWorkerUploadForm(script, {
        compatibilityDate: requestedCompatibilityDate || currentSettings?.compatibilityDate ||
          (currentSettings ? "" : currentCompatibilityDate()),
        compatibilityFlags: currentSettings?.compatibilityFlags || [],
        keepBindings,
        keepAssets: Boolean(currentSettings),
        preservedMetadata: currentSettings?.preservedMetadata,
      });
      const payload = await this.cloudflareClient.putMultipart(
        `accounts/${resolved.accountId}/workers/scripts/${workerName}`,
        formData,
        { sensitive: true }
      );
      const worker = normalizeWorker(payload.result);
      if (worker.id !== workerName) {
        throw new HttpError(502, "Cloudflare Worker 上传结果与请求不一致，请重新读取后重试。");
      }

      return {
        accountId: resolved.accountId,
        worker,
      };
    });
  }

  async deleteWorker(accountId, scriptName) {
    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(scriptName);

    return this.withWorkerMutation(resolved.accountId, workerName, async () => {
      await this.cloudflareClient.deleteAny(
        `accounts/${resolved.accountId}/workers/scripts/${workerName}`
      );

      return { accountId: resolved.accountId, id: workerName };
    });
  }

  async getSettings(accountId, scriptName, { strict = false } = {}) {
    assertCloudflareId(accountId, "账号 ID");
    const workerName = assertWorkerName(scriptName);
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/workers/scripts/${workerName}/settings`
    );

    assertCurrentSettings(payload?.result);

    return {
      ...normalizeSettings(payload.result || {}),
      ...(strict ? { preservedMetadata: preservedSettingsMetadata(payload.result) } : {}),
    };
  }

  async updateSettings(accountId, scriptName, input = {}) {
    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(scriptName);
    return this.withWorkerMutation(resolved.accountId, workerName, async () => {
      const currentSettings = await this.getSettings(resolved.accountId, workerName, { strict: true });
      const formData = new FormData();
      const settings = normalizeSettingsInput(input, currentSettings);
      formData.append("settings", new Blob([JSON.stringify(settings)], {
        type: "application/json",
      }), "settings.json");
      const payload = await this.cloudflareClient.patchMultipart(
        `accounts/${resolved.accountId}/workers/scripts/${workerName}/settings`,
        formData,
        { sensitive: settings.bindings?.some((binding) => binding.type === "secret_text") }
      );
      assertCurrentSettings(payload?.result);

      return {
        accountId: resolved.accountId,
        settings: normalizeSettings(payload.result || {}),
      };
    });
  }

  async listSecrets(accountId, scriptName) {
    assertCloudflareId(accountId, "账号 ID");
    const workerName = assertWorkerName(scriptName);
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/workers/scripts/${workerName}/secrets`
    );

    if (!Array.isArray(payload.result)) {
      throw new HttpError(502, "Cloudflare Worker Secrets 返回格式异常，请稍后重试。");
    }

    return payload.result.map(normalizeSecret);
  }

  async putSecret(accountId, scriptName, input = {}) {
    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(scriptName);
    const name = assertBindingName(input.name);
    const text = String(input.text ?? input.value ?? "");

    if (!text) {
      throw new HttpError(400, "Secret 值不能为空");
    }

    return this.withWorkerMutation(resolved.accountId, workerName, async () => {
      const payload = await this.cloudflareClient.put(
        `accounts/${resolved.accountId}/workers/scripts/${workerName}/secrets`,
        { name, text, type: "secret_text" },
        { sensitive: true }
      );
      const secret = normalizeSecret(payload.result);
      if (secret.name !== name) {
        throw new HttpError(502, "Cloudflare Worker Secret 写入结果与请求不一致，请重新读取后重试。");
      }

      return secret;
    });
  }

  async deleteSecret(accountId, scriptName, secretName) {
    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(scriptName);
    const name = assertBindingName(secretName);

    return this.withWorkerMutation(resolved.accountId, workerName, async () => {
      await this.cloudflareClient.delete(
        `accounts/${resolved.accountId}/workers/scripts/${workerName}/secrets/${name}`
      );

      return { name };
    });
  }

  async listSchedules(accountId, scriptName) {
    assertCloudflareId(accountId, "账号 ID");
    const workerName = assertWorkerName(scriptName);
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/workers/scripts/${workerName}/schedules`
    );
    return readCronSchedules(payload);
  }

  async updateSchedules(accountId, scriptName, input = {}) {
    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(scriptName);
    const payload = await this.cloudflareClient.put(
      `accounts/${resolved.accountId}/workers/scripts/${workerName}/schedules`,
      normalizeCronInput(input)
    );
    return {
      accountId: resolved.accountId,
      schedules: readCronSchedules(payload),
    };
  }

  async listDeployments(accountId, scriptName) {
    assertCloudflareId(accountId, "账号 ID");
    const workerName = assertWorkerName(scriptName);
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/workers/scripts/${workerName}/deployments`
    );
    const deployments = Array.isArray(payload.result)
      ? payload.result
      : Array.isArray(payload.result?.deployments)
        ? payload.result.deployments
        : [];

    return deployments.map(normalizeDeployment);
  }

  async createTail(accountId, scriptName) {
    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(scriptName);
    const payload = await this.cloudflareClient.post(
      `accounts/${resolved.accountId}/workers/scripts/${workerName}/tails`,
      {}
    );

    const tail = payload?.result;
    if (!tail || typeof tail !== "object" || Array.isArray(tail) ||
        ![tail.id, tail.url].some((value) => typeof value === "string" && value.trim())) {
      throw new HttpError(502, "Cloudflare 已接受请求但未返回 Tail 会话信息，请重试或到 Cloudflare 控制台确认");
    }

    return {
      accountId: resolved.accountId,
      tail,
      note: "Cloudflare Tail 会话用于实时日志流，请使用返回的 url 或 id 在前端建立日志查看连接。",
    };
  }

  async listQueues(accountId = "") {
    const resolved = await this.resolveAccountId(accountId);
    const payload = await this.cloudflareClient.get(`accounts/${resolved.accountId}/queues`);
    const queues = Array.isArray(payload.result)
      ? payload.result
      : Array.isArray(payload.result?.queues)
        ? payload.result.queues
        : [];

    return queues.map(normalizeQueue);
  }

  async getSubdomainStatus(accountId, scriptName) {
    assertCloudflareId(accountId, "账号 ID");
    const workerName = assertWorkerName(scriptName);
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/workers/scripts/${workerName}/subdomain`
    );

    return normalizeSubdomainStatus(payload?.result);
  }

  async updateSubdomain(accountId, scriptName, input = {}) {
    if (typeof input?.enabled !== "boolean" ||
        (input.previewsEnabled !== undefined && typeof input.previewsEnabled !== "boolean")) {
      throw new HttpError(400, "Worker 子域和预览的启用状态必须是布尔值");
    }

    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(scriptName);
    const enabled = Boolean(input.enabled);
    const body = {
      enabled,
      previews_enabled:
        input.previewsEnabled === undefined ? enabled : Boolean(input.previewsEnabled),
    };
    const payload = await this.cloudflareClient.post(
      `accounts/${resolved.accountId}/workers/scripts/${workerName}/subdomain`,
      body
    );
    const result = payload.result;
    if (!result || typeof result !== "object" || Array.isArray(result) ||
        typeof result.enabled !== "boolean" || result.enabled !== body.enabled ||
        (Object.hasOwn(result, "previews_enabled") && result.previews_enabled !== body.previews_enabled)) {
      throw new HttpError(502, "Cloudflare Worker 子域写入结果未确认，请重新读取后重试。");
    }

    return {
      accountId: resolved.accountId,
      subdomain: normalizeSubdomainStatus(result),
    };
  }

  async listRoutes(zoneId, scriptName = "") {
    assertCloudflareId(zoneId, "区域 ID");
    const workerName = scriptName ? assertWorkerName(scriptName) : "";
    const payload = await this.cloudflareClient.get(`zones/${zoneId}/workers/routes`);

    if (!Array.isArray(payload.result)) {
      throw new HttpError(502, "Cloudflare Worker 路由返回格式异常，请稍后重试。");
    }

    return payload.result
      .map(normalizeRoute)
      .filter((route) => !workerName || route.script === workerName)
      .sort((left, right) => left.pattern.localeCompare(right.pattern));
  }

  async getZoneName(zoneId, fallbackZoneName = "") {
    const zoneName = String(fallbackZoneName || "").trim().toLowerCase();

    if (zoneName) {
      return zoneName;
    }

    const payload = await this.cloudflareClient.get(`zones/${zoneId}`);
    const fetchedZoneName = String(payload.result?.name || "").trim().toLowerCase();

    if (!fetchedZoneName) {
      throw new HttpError(502, "Cloudflare 区域返回格式异常，请稍后重试。");
    }

    return fetchedZoneName;
  }

  async createRouteWithoutLock(zoneId, input = {}) {
    const payload = await this.cloudflareClient.post(`zones/${zoneId}/workers/routes`, {
      pattern: input.pattern,
      script: input.scriptName,
    });

    return normalizeRoute(payload.result || {});
  }

  async createRoute(zoneId, input = {}) {
    assertCloudflareId(zoneId, "区域 ID");
    const workerName = assertWorkerName(input.scriptName);
    const zoneName = await this.getZoneName(zoneId, input.zoneName);
    const pattern = normalizeZoneScopedHostname(input.pattern, zoneName, {
      allowPath: true,
    });
    return this.withRouteMutation(zoneId, () =>
      this.createRouteWithoutLock(zoneId, { pattern, scriptName: workerName })
    );
  }

  async restorePreferredDnsRecord(zoneId, hostname, previousRecords, expected) {
    const currentRecords = (await this.dnsRecordsService.listRecords(zoneId))
      .filter((record) => sameDnsValue(record.name, hostname));

    if (currentRecords.length === previousRecords.length &&
        previousRecords.every((previous) =>
          currentRecords.some((record) => samePreferredDnsSnapshot(record, previous)))) {
      return;
    }

    if (previousRecords.length === 1) {
      const previous = previousRecords[0];

      const current = currentRecords.find((record) => record.id === previous.id);
      if (!current || !matchesPreferredDnsTarget(current, expected)) {
        throw new HttpError(409, `DNS record ${hostname} changed during rollback; review its current value`);
      }

      const restored = await this.dnsRecordsService.updateRecord(
        zoneId,
        previous.id,
        {
          type: previous.type,
          name: previous.name,
          content: previous.content,
          ttl: previous.ttl,
          proxied: previous.proxied,
          comment: previous.comment,
        },
        { expectedRecord: expected, unchangedRecord: previous }
      );
      if (!samePreferredDnsSnapshot(restored, previous)) {
        throw new HttpError(502, `DNS record ${hostname} restore response was not confirmed`);
      }
      return;
    }

    if (previousRecords.length === 0 && currentRecords.length === 0) return;
    if (previousRecords.length !== 0 || currentRecords.some((record) => !matchesPreferredDnsTarget(record, expected))) {
      throw new HttpError(409, `DNS record ${hostname} changed during rollback; review its current value`);
    }

    for (const record of currentRecords) {
      await this.dnsRecordsService.deleteRecord(zoneId, record.id, { expectedRecord: expected });
    }

    const remaining = (await this.dnsRecordsService.listRecords(zoneId))
      .filter((record) => sameDnsValue(record.name, hostname));
    if (remaining.length) {
      throw new HttpError(502, `DNS record ${hostname} delete was not confirmed`);
    }
  }

  async createPreferredRoute(zoneId, input = {}) {
    assertCloudflareId(zoneId, "区域 ID");

    if (!this.dnsRecordsService) {
      throw new HttpError(500, "DNS 记录服务未初始化，无法添加 Worker 优选");
    }

    const workerName = assertWorkerName(input.scriptName);
    const preferredHostname = normalizeHostname(input.preferredHostname, "优选域名");
    const zoneName = await this.getZoneName(zoneId, input.zoneName);
    const pattern = normalizeZoneScopedHostname(input.pattern || input.accessHostname, zoneName, {
      allowPath: true,
    });
    const { hostname: accessHostname, path } = splitRoutePattern(pattern);

    if (path !== "/*") {
      throw new HttpError(400, "Worker 优选路由模式必须是访问域名 + /*");
    }

    return this.withRouteMutation(zoneId, async () => {
      const dnsTarget = {
        type: "CNAME",
        name: accessHostname,
        content: preferredHostname,
        ttl: 1,
        proxied: false,
        comment: preferredRouteComment,
      };
      const previousRecords = (await this.dnsRecordsService.listRecords(zoneId))
        .filter((record) => sameDnsValue(record.name, accessHostname));
      const existingRoute = (await this.listRoutes(zoneId)).find(
        (route) => route.pattern === pattern
      );

      if (existingRoute && existingRoute.script !== workerName) {
        throw new HttpError(
          409,
          `${pattern} 已绑定到 Worker ${existingRoute.script || "unknown"}，请先删除原路由`
        );
      }

      const route =
        existingRoute ||
        (await this.createRouteWithoutLock(zoneId, { pattern, scriptName: workerName }));
      let dnsRecord;

      try {
        dnsRecord = await this.dnsRecordsService.upsertCnameRecord(zoneId, dnsTarget);
      } catch (error) {
        const cleanupFailures = [];
        try {
          await this.restorePreferredDnsRecord(zoneId, accessHostname, previousRecords, dnsTarget);
        } catch (cleanupError) {
          cleanupFailures.push(`DNS ${accessHostname}: ${cleanupError.message}`);
        }

        if (!existingRoute && route?.id) {
          try {
            await this.deleteRouteWithoutLock(zoneId, route.id);
          } catch (cleanupError) {
            cleanupFailures.push(`Worker route ${route.id}: ${cleanupError.message}`);
          }
        }

        if (cleanupFailures.length) {
          throw new HttpError(error.statusCode || 502,
            `${error.message}; cleanup failed: ${cleanupFailures.join("; ")}`);
        }

        throw error;
      }
      return {
        accessHostname,
        dnsRecord,
        preferredHostname,
        route,
        routePattern: pattern,
        zoneId,
        zoneName,
      };
    });
  }

  async deleteRoute(zoneId, routeId) {
    assertCloudflareId(zoneId, "区域 ID");
    assertCloudflareResourceId(routeId, "Worker 路由 ID");

    return this.withRouteMutation(zoneId, () => this.deleteRouteWithoutLock(zoneId, routeId));
  }

  async deleteRouteWithoutLock(zoneId, routeId) {
    await this.cloudflareClient.delete(`zones/${zoneId}/workers/routes/${routeId}`);

    return { id: routeId };
  }

  async listDomains(accountId, filters = {}) {
    assertCloudflareId(accountId, "账号 ID");
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/workers/domains`,
      filters
    );

    if (!Array.isArray(payload.result)) {
      throw new HttpError(502, "Cloudflare Worker 自定义域返回格式异常，请稍后重试。");
    }

    return payload.result.map(normalizeDomain).sort((left, right) => {
      return left.hostname.localeCompare(right.hostname);
    });
  }

  async createDomain(accountId, input = {}) {
    const resolved = await this.resolveAccountId(accountId);
    const workerName = assertWorkerName(input.scriptName);
    const zoneId = String(input.zoneId || "").trim();
    assertCloudflareId(zoneId, "区域 ID");
    const zoneName = await this.getZoneName(zoneId, input.zoneName);
    const hostname = normalizeZoneScopedHostname(input.hostname, zoneName);
    const payload = await this.cloudflareClient.put(
      `accounts/${resolved.accountId}/workers/domains`,
      {
        hostname,
        service: workerName,
        environment: "production",
        zone_id: zoneId,
        zone_name: zoneName,
      }
    );

    return normalizeDomain(payload.result || {});
  }

  async deleteDomain(accountId, domainId) {
    const resolved = await this.resolveAccountId(accountId);
    assertCloudflareResourceId(domainId, "Worker 自定义域 ID");

    await this.cloudflareClient.delete(
      `accounts/${resolved.accountId}/workers/domains/${domainId}`
    );

    return { accountId: resolved.accountId, id: domainId };
  }
}
