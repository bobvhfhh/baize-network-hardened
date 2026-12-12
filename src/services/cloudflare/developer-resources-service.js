import { randomBytes } from "node:crypto";
import { HttpError } from "../../lib/http-error.js";
import { assertD1SqlAllowed } from "../../lib/sql-safety.js";
import { assertCloudflareId, assertCloudflareResourceId } from "./cloudflare-id.js";
import { maxKvValueBytes } from "./developer-resource-limits.js";
import { assertListPageLimit } from "./pagination.js";

const resourceTypes = new Set(["pages", "d1", "r2", "kv", "tunnels"]);
const resourceNamePattern = /^[a-z0-9][a-z0-9._-]{0,62}$/i;
const r2BucketNamePattern = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

function assertResourceType(type) {
  const normalizedType = String(type || "").trim().toLowerCase();

  if (!resourceTypes.has(normalizedType)) {
    throw new HttpError(404, "资源模块不存在");
  }

  return normalizedType;
}

function assertResourceName(value, label, { r2 = false } = {}) {
  const name = String(value || "").trim();
  const pattern = r2 ? r2BucketNamePattern : resourceNamePattern;

  if (!pattern.test(name)) {
    throw new HttpError(
      400,
      r2
        ? `${label} 只能包含小写字母、数字和连字符，长度 3-63`
        : `${label} 只能包含字母、数字、点、下划线和连字符，长度 1-63`
    );
  }

  return r2 ? name.toLowerCase() : name;
}

function normalizeAccount(account = {}) {
  assertResourceItem(account, account?.id);
  return {
    id: account.id || "",
    name: account.name || account.id || "Cloudflare Account",
    type: account.type || "",
  };
}

function listFromPayload(payload, nestedKeys = []) {
  if (Array.isArray(payload.result)) {
    return payload.result;
  }

  for (const key of nestedKeys) {
    if (Array.isArray(payload.result?.[key])) {
      return payload.result[key];
    }
  }

  return null;
}

function isWellFormedUnicode(value) {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);

    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);

      if (Number.isNaN(nextCodeUnit) || nextCodeUnit < 0xdc00 || nextCodeUnit > 0xdfff) {
        return false;
      }

      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }

  return true;
}

function assertKvKey(value) {
  const key = String(value ?? "");

  if (!isWellFormedUnicode(key)) {
    throw new HttpError(400, "KV Key 必须是有效的 Unicode 字符串");
  }

  if (!key || Buffer.byteLength(key, "utf8") > 512) {
    throw new HttpError(400, "KV Key 不能为空，且长度不能超过 512");
  }

  if (key.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new HttpError(400, "KV Key 不能包含会改变请求路径的点路径段");
  }

  return key;
}

function assertR2ObjectKey(value) {
  const key = String(value ?? "");

  if (!isWellFormedUnicode(key)) {
    throw new HttpError(400, "R2 对象 Key 必须是有效的 Unicode 字符串");
  }

  if (!key || Buffer.byteLength(key, "utf8") > 1024) {
    throw new HttpError(400, "R2 对象 Key 不能为空，且长度不能超过 1024");
  }

  if (key.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new HttpError(400, "R2 对象 Key 不能包含会改变请求路径的点路径段");
  }

  return key;
}

function encodeR2ObjectKey(key) {
  return key.split("/").map((segment) => encodeURIComponent(segment)).join("/");
}

async function readResourceWriteResponse(response, label) {
  try {
    const payload = await response.json();

    if (payload?.success !== true) {
      throw new HttpError(502, `Cloudflare ${label} 写入响应异常或操作失败。`);
    }

    return payload;
  } catch (error) {
    if (error instanceof HttpError) {
      throw error;
    }

    throw new HttpError(502, `Cloudflare ${label} 写入响应异常或操作失败。`);
  }
}

function kvValueTooLargeError() {
  return new HttpError(413, "该 KV Value 超过文本编辑器支持的 5 MiB 上限。");
}

async function readKvValueBytes(response) {
  const contentLength = response.headers.get("content-length");
  const contentEncoding = response.headers.get("content-encoding");

  if (contentLength !== null && (!contentEncoding || contentEncoding.toLowerCase() === "identity") &&
      Number(contentLength) > maxKvValueBytes) {
    await response.body?.cancel().catch(() => {});
    throw kvValueTooLargeError();
  }

  const reader = response.body?.getReader();

  if (!reader) {
    return new Uint8Array();
  }

  const chunks = [];
  let totalBytes = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    totalBytes += value.byteLength;

    if (totalBytes > maxKvValueBytes) {
      await reader.cancel().catch(() => {});
      throw kvValueTooLargeError();
    }

    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

function normalizePagesDeployment(deployment = {}) {
  assertResourceItem(deployment, deployment?.id);
  return {
    id: deployment.id || "",
    projectName: deployment.project_name || "",
    url: deployment.url || "",
    environment: deployment.environment || "",
    branch: deployment.deployment_trigger?.metadata?.branch || deployment.production_branch || "",
    status: deployment.latest_stage?.status || deployment.stage || "",
    createdOn: deployment.created_on || "",
    modifiedOn: deployment.modified_on || "",
  };
}

function normalizePagesDomain(domain = {}) {
  assertResourceItem(domain, domain?.id || domain?.name);
  return {
    id: domain.id || domain.name || "",
    name: domain.name || domain.hostname || "",
    status: domain.status || "",
    createdOn: domain.created_on || "",
  };
}

function normalizeD1QueryResult(result = {}) {
  if (!result || typeof result !== "object" || Array.isArray(result) ||
      result.success !== true || !Array.isArray(result.results) ||
      result.results.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
    throw new HttpError(502, "Cloudflare D1 查询结果返回格式异常。");
  }
  return {
    success: result.success !== false,
    meta: result.meta || {},
    results: Array.isArray(result.results) ? result.results : [],
    duration: result.duration || result.meta?.duration || 0,
  };
}

function normalizeR2Object(object = {}) {
  assertResourceItem(object, object?.key || object?.name, { allowWhitespace: true });
  return {
    key: object.key || object.name || "",
    size: object.size || 0,
    etag: object.etag || object.httpEtag || "",
    uploaded: object.uploaded || object.last_modified || "",
    storageClass: object.storage_class || "",
    checksums: object.checksums || {},
  };
}

function normalizeKvKey(key = {}) {
  assertResourceItem(key, key?.name, { allowWhitespace: true });
  return {
    name: key.name || "",
    expiration: key.expiration || null,
    metadata: key.metadata || null,
  };
}

function normalizePagesBuildConfig(project) {
  const config = project.build_config;

  if (!config || typeof config !== "object" || Array.isArray(config) ||
      typeof project.production_branch !== "string" || !project.production_branch.trim()) {
    return null;
  }

  const fields = { buildCommand: "build_command", destinationDir: "destination_dir", rootDir: "root_dir" };
  const normalized = { productionBranch: project.production_branch };

  for (const [key, field] of Object.entries(fields)) {
    if (config[field] !== undefined && config[field] !== null && typeof config[field] !== "string") {
      return null;
    }

    normalized[key] = config[field] ?? "";
  }

  return normalized;
}

function assertResourceItem(item, id, { allowWhitespace = false } = {}) {
  if (!item || typeof item !== "object" || Array.isArray(item) ||
      typeof id !== "string" || !(allowWhitespace ? id : id.trim())) {
    throw new HttpError(502, "Cloudflare 资源返回格式异常，请刷新后重试。");
  }
}

function decodeResourceId(resourceId) {
  try {
    return decodeURIComponent(String(resourceId || ""));
  } catch {
    throw new HttpError(400, "资源 ID 的 URL 编码无效");
  }
}

function assertPagesName(value) {
  const name = assertResourceName(value, "Pages 项目名称");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new HttpError(400, "Pages 项目名称只能包含小写字母、数字和连字符");
  }
  return name;
}

function normalizePagesProject(project = {}) {
  assertResourceItem(project, project?.name || project?.id);
  const deployment = project.latest_deployment || project.canonical_deployment || {};

  return {
    id: project.name || project.id || "",
    name: project.name || project.id || "",
    badge: project.production_branch || "main",
    createdOn: project.created_on || "",
    modifiedOn: deployment.modified_on || deployment.created_on || "",
    status: deployment.latest_stage?.status || deployment.stage || project.status || "",
    description: project.subdomain || `${project.name || "project"}.pages.dev`,
    productionBranch: typeof project.production_branch === "string" ? project.production_branch : null,
    buildConfig: normalizePagesBuildConfig(project),
    meta: [
      ["生产分支", project.production_branch || "-"],
      ["部署", deployment.id || "-"],
      ["域名", Array.isArray(project.domains) ? project.domains.length : 0],
    ],
  };
}

function hasPagesWriteConfirmation(project, projectName, body) {
  assertResourceItem(project, project?.name || project?.id);
  const mismatch = () => {
    throw new HttpError(502, "Cloudflare Pages 构建配置写入结果未确认，请重新读取后重试。");
  };
  let complete = true;
  if (project.name === undefined) complete = false;
  else if (project.name !== projectName) mismatch();

  if (Object.hasOwn(body, "production_branch")) {
    if (project.production_branch === undefined) complete = false;
    else if (project.production_branch !== body.production_branch) mismatch();
  }
  for (const [field, value] of Object.entries(body.build_config || {})) {
    const config = project.build_config;
    if (!config || typeof config !== "object" || Array.isArray(config) || config[field] === undefined) {
      complete = false;
    } else if (config[field] !== value && !(config[field] === null && value === "")) {
      mismatch();
    }
  }
  return complete;
}

function normalizeD1Database(database = {}) {
  assertResourceItem(database, database?.uuid || database?.id);
  return {
    id: database.uuid || database.id || "",
    name: database.name || database.uuid || database.id || "",
    badge: database.version || "D1",
    createdOn: database.created_at || database.created_on || "",
    modifiedOn: database.modified_at || database.modified_on || "",
    status: database.running_in_region || database.primary_location_hint || "",
    description: database.uuid || database.id || "Cloudflare D1 Database",
    meta: [
      ["UUID", database.uuid || database.id || "-"],
      ["表数量", database.num_tables ?? "-"],
      ["大小", database.file_size ? `${database.file_size} B` : "-"],
    ],
  };
}

function normalizeR2Bucket(bucket = {}) {
  assertResourceItem(bucket, bucket?.name);
  return {
    id: bucket.name || "",
    name: bucket.name || "",
    badge: bucket.location || bucket.jurisdiction || "R2",
    createdOn: bucket.creation_date || bucket.created_at || "",
    modifiedOn: bucket.modified_at || "",
    status: bucket.storage_class || bucket.location || "",
    description: bucket.name ? `${bucket.name} bucket` : "Cloudflare R2 Bucket",
    meta: [
      ["位置", bucket.location || bucket.jurisdiction || "Auto"],
      ["创建时间", bucket.creation_date || bucket.created_at || "-"],
      ["对象", bucket.object_count ?? "-"],
    ],
  };
}

function normalizeKvNamespace(namespace = {}) {
  assertResourceItem(namespace, namespace?.id);
  return {
    id: namespace.id || "",
    name: namespace.title || namespace.id || "",
    badge: "KV",
    createdOn: namespace.created_on || namespace.created_at || "",
    modifiedOn: namespace.modified_on || "",
    status: namespace.supports_url_encoding ? "URL Encoding" : "",
    description: namespace.id || "Workers KV Namespace",
    meta: [
      ["Namespace ID", namespace.id || "-"],
      ["标题", namespace.title || "-"],
      ["URL Encoding", namespace.supports_url_encoding ? "支持" : "默认"],
    ],
  };
}

function normalizeTunnel(tunnel = {}) {
  assertResourceItem(tunnel, tunnel?.id);
  const connections = tunnel.connections === undefined ? [] : tunnel.connections;
  if (!Array.isArray(connections) || connections.some((connection) =>
    !connection || typeof connection !== "object" || Array.isArray(connection))) {
    throw new HttpError(502, "Cloudflare Tunnel 连接列表返回格式异常，请刷新后重试。");
  }
  const activeConnections = connections.filter((connection) => !connection.is_pending_reconnect).length;

  return {
    id: tunnel.id || "",
    name: tunnel.name || tunnel.id || "",
    badge: tunnel.config_src || "cloudflared",
    configSrc: tunnel.config_src || "",
    createdOn: tunnel.created_at || tunnel.created_on || "",
    modifiedOn: tunnel.conns_active_at || "",
    status: tunnel.status || (activeConnections ? "active" : "inactive"),
    description: tunnel.id || "Cloudflare Tunnel",
    meta: [
      ["Tunnel ID", tunnel.id || "-"],
      ["连接器", activeConnections],
      ["配置源", tunnel.config_src || "cloudflared"],
    ],
  };
}

function normalizeTunnelConfiguration(configuration, message) {
  const config = configuration?.config;

  if (!configuration || typeof configuration !== "object" || Array.isArray(configuration) ||
      !config || typeof config !== "object" || Array.isArray(config) ||
      !Array.isArray(config.ingress)) {
    throw new HttpError(502, message);
  }

  return configuration;
}

const definitions = {
  pages: {
    listPath: (accountId) => `accounts/${accountId}/pages/projects`,
    createPath: (accountId) => `accounts/${accountId}/pages/projects`,
    deletePath: (accountId, projectName) =>
      `accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}`,
    perPage: 10,
    normalize: normalizePagesProject,
    listKeys: [],
    createBody(input) {
      const name = assertPagesName(input.name);
      return {
        name,
        production_branch: String(input.productionBranch || "main").trim() || "main",
      };
    },
    normalizeId(id) {
      return assertPagesName(id);
    },
    createMethod: "post",
  },
  d1: {
    listPath: (accountId) => `accounts/${accountId}/d1/database`,
    createPath: (accountId) => `accounts/${accountId}/d1/database`,
    deletePath: (accountId, databaseId) => `accounts/${accountId}/d1/database/${databaseId}`,
    normalize: normalizeD1Database,
    listKeys: ["databases"],
    createBody(input) {
      return { name: assertResourceName(input.name, "D1 数据库名称") };
    },
    normalizeId(id) {
      assertCloudflareResourceId(id, "D1 数据库 ID");
      return id;
    },
    createMethod: "post",
  },
  r2: {
    listPath: (accountId) => `accounts/${accountId}/r2/buckets`,
    createPath: (accountId) => `accounts/${accountId}/r2/buckets`,
    deletePath: (accountId, bucketName) =>
      `accounts/${accountId}/r2/buckets/${assertResourceName(bucketName, "R2 存储桶名称", {
        r2: true,
      })}`,
    normalize: normalizeR2Bucket,
    listKeys: ["buckets"],
    createBody(input) {
      return {
        name: assertResourceName(input.name, "R2 存储桶名称", { r2: true }),
        jurisdiction: input.jurisdiction === "eu" || input.jurisdiction === "fedramp"
          ? input.jurisdiction
          : "default",
      };
    },
    normalizeId(id) {
      return assertResourceName(id, "R2 存储桶名称", { r2: true });
    },
    createMethod: "post",
  },
  kv: {
    listPath: (accountId) => `accounts/${accountId}/storage/kv/namespaces`,
    createPath: (accountId) => `accounts/${accountId}/storage/kv/namespaces`,
    deletePath: (accountId, namespaceId) =>
      `accounts/${accountId}/storage/kv/namespaces/${namespaceId}`,
    normalize: normalizeKvNamespace,
    listKeys: ["namespaces"],
    createBody(input) {
      return { title: assertResourceName(input.name, "KV 命名空间名称") };
    },
    normalizeId(id) {
      assertCloudflareResourceId(id, "KV 命名空间 ID");
      return id;
    },
    createMethod: "post",
  },
  tunnels: {
    listPath: (accountId) => `accounts/${accountId}/cfd_tunnel`,
    listQuery: { is_deleted: false },
    createPath: (accountId) => `accounts/${accountId}/cfd_tunnel`,
    deletePath: (accountId, tunnelId) => `accounts/${accountId}/cfd_tunnel/${tunnelId}`,
    normalize: normalizeTunnel,
    listKeys: ["tunnels"],
    createBody(input) {
      return {
        name: assertResourceName(input.name, "Tunnel 名称"),
        config_src: input.configSrc === "local" ? "local" : "cloudflare",
        tunnel_secret: input.tunnelSecret || randomBytes(32).toString("base64"),
      };
    },
    normalizeId(id) {
      assertCloudflareResourceId(id, "Tunnel ID");
      return id;
    },
    createMethod: "post",
  },
};

export class DeveloperResourcesService {
  constructor({ cloudflareClient, perPage = 50 }) {
    this.cloudflareClient = cloudflareClient;
    this.perPage = perPage;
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

  async list(type, accountId = "") {
    const resourceType = assertResourceType(type);
    const definition = definitions[resourceType];
    const resolved = await this.resolveAccountId(accountId);
    const resources = await this.listResourceItems(definition, resolved.accountId);

    return {
      accounts: resolved.accounts,
      accountId: resolved.accountId,
      type: resourceType,
      items: resources.map(definition.normalize),
      warnings: [],
    };
  }

  async listResourceItems(definition, accountId) {
    const resources = [];
    let page = 1;
    let totalPages = 1;
    let cursor = "";
    const seenCursors = new Set();

    do {
      assertListPageLimit(page);

      const payload = await this.cloudflareClient.get(definition.listPath(accountId), {
        page,
        per_page: definition.perPage || this.perPage,
        ...(cursor ? { cursor } : {}),
        ...(definition.listQuery || {}),
      });
      const pageResources = listFromPayload(payload, definition.listKeys);

      if (!Array.isArray(pageResources)) {
        throw new HttpError(502, "Cloudflare 资源列表返回格式异常，请稍后重试。");
      }

      resources.push(...pageResources);

      const nextCursor =
        payload.result_info?.cursor ||
        payload.result?.cursor ||
        payload.result_info?.cursors?.after ||
        "";

      if (nextCursor) {
        if (typeof nextCursor !== "string" || seenCursors.has(nextCursor)) {
          throw new HttpError(502, "Cloudflare 资源列表返回无效或重复 cursor，已停止加载。");
        }

        seenCursors.add(nextCursor);
        cursor = nextCursor;
        page += 1;
        totalPages = page;
        continue;
      }

      cursor = "";
      const reportedTotalPages = Number(payload.result_info?.total_pages);
      totalPages =
        Number.isFinite(reportedTotalPages) && reportedTotalPages >= page
          ? reportedTotalPages
          : page;
      page += 1;
    } while (cursor || page <= totalPages);

    return resources;
  }

  async create(type, accountId = "", input = {}) {
    const resourceType = assertResourceType(type);
    const definition = definitions[resourceType];
    const resolved = await this.resolveAccountId(accountId);
    const body = definition.createBody(input);
    const path =
      typeof definition.createPath === "function"
        ? definition.createPath(resolved.accountId, input)
        : definition.createPath;
    const payload = await this.cloudflareClient[definition.createMethod](path, body, {
      sensitive: resourceType === "tunnels",
    });
    const result = payload.result?.bucket || payload.result;
    const normalized = definition.normalize(result);

    return {
      accountId: resolved.accountId,
      type: resourceType,
      item: normalized,
    };
  }

  async delete(type, accountId = "", resourceId = "") {
    const resourceType = assertResourceType(type);
    const definition = definitions[resourceType];
    const resolved = await this.resolveAccountId(accountId);
    const normalizedId = definition.normalizeId(decodeResourceId(resourceId));

    await this.cloudflareClient.deleteAny(
      definition.deletePath(resolved.accountId, normalizedId)
    );

    return { accountId: resolved.accountId, type: resourceType, id: normalizedId };
  }

  async getDetail(type, accountId = "", resourceId = "", options = {}) {
    const resourceType = assertResourceType(type);
    const definition = definitions[resourceType];
    const resolved = await this.resolveAccountId(accountId);
    const id = definition.normalizeId(decodeResourceId(resourceId));
    const warnings = [];
    const detail = {
      accountId: resolved.accountId,
      accounts: resolved.accounts,
      type: resourceType,
      id,
      item: null,
      extras: {},
      warnings,
    };

    if (resourceType === "pages") {
      detail.item = await this.getPagesProject(resolved.accountId, id);
      detail.extras.deployments = await this.listPagesDeployments(resolved.accountId, id).catch(
        (error) => {
          warnings.push(`部署记录读取失败：${error.message}`);
          return [];
        }
      );
      detail.extras.domains = await this.listPagesDomains(resolved.accountId, id).catch(
        (error) => {
          warnings.push(`自定义域读取失败：${error.message}`);
          return [];
        }
      );
      return detail;
    }

    if (resourceType === "d1") {
      detail.item = await this.getD1Database(resolved.accountId, id);
      detail.extras.tables = await this.listD1Tables(resolved.accountId, id).catch((error) => {
        warnings.push(`表列表读取失败：${error.message}`);
        return [];
      });
      return detail;
    }

    if (resourceType === "r2") {
      detail.item = await this.getR2Bucket(resolved.accountId, id);
      detail.extras.objects = await this.listR2Objects(resolved.accountId, id).catch((error) => {
        warnings.push(`对象列表读取失败：${error.message}`);
        return [];
      });
      return detail;
    }

    if (resourceType === "kv") {
      detail.item = await this.getKvNamespace(resolved.accountId, id);
      const page = await this.listKvKeysPage(resolved.accountId, id, options);
      detail.extras.keys = page.keys;
      detail.extras.keysCursor = page.cursor;
      return detail;
    }

    detail.item = await this.getTunnel(resolved.accountId, id);
    if (detail.item.configSrc === "local") {
      detail.extras.configuration = null;
      warnings.push("此 Tunnel 使用本地配置，请在 cloudflared 配置文件中修改 ingress。");
      return detail;
    }
    detail.extras.configuration = await this.getTunnelConfiguration(resolved.accountId, id).catch(
      (error) => {
        warnings.push(`Tunnel ingress 配置读取失败：${error.message}`);
        return null;
      }
    );
    return detail;
  }

  async getPagesProject(accountId, projectName) {
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}`
    );

    return normalizePagesProject(payload.result || {});
  }

  async listPagesDeployments(accountId, projectName) {
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/deployments`,
      { page: 1, per_page: 10 }
    );
    const deployments = listFromPayload(payload, ["deployments"]);
    if (!deployments) {
      throw new HttpError(502, "Cloudflare Pages 部署列表返回格式异常，请刷新后重试。");
    }

    return deployments.map(normalizePagesDeployment);
  }

  async listPagesDomains(accountId, projectName) {
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/pages/projects/${encodeURIComponent(projectName)}/domains`
    );
    const domains = listFromPayload(payload, ["domains"]);
    if (!domains) {
      throw new HttpError(502, "Cloudflare Pages 域名列表返回格式异常，请刷新后重试。");
    }

    return domains.map(normalizePagesDomain);
  }

  async updatePagesBuildConfig(accountId = "", projectName = "", input = {}) {
    const normalizedProjectName = definitions.pages.normalizeId(projectName);
    const body = {};

    if (input.productionBranch !== undefined) {
      if (typeof input.productionBranch !== "string" || !input.productionBranch.trim() ||
          !isWellFormedUnicode(input.productionBranch)) {
        throw new HttpError(400, "Pages 生产分支必须是非空的 Unicode 字符串");
      }

      body.production_branch = input.productionBranch;
    }

    for (const [key, field] of Object.entries({ buildCommand: "build_command", destinationDir: "destination_dir", rootDir: "root_dir" })) {
      if (input[key] !== undefined) {
        if (typeof input[key] !== "string" || !isWellFormedUnicode(input[key])) {
          throw new HttpError(400, "Pages 构建配置必须是有效的 Unicode 字符串");
        }

        body.build_config ||= {};
        body.build_config[field] = input[key];
      }
    }

    if (Object.keys(body).length === 0) {
      throw new HttpError(400, "没有可保存的 Pages 构建配置");
    }

    const resolved = await this.resolveAccountId(accountId);
    const payload = await this.cloudflareClient.patch(
      `accounts/${resolved.accountId}/pages/projects/${encodeURIComponent(normalizedProjectName)}`,
      body
    );
    let confirmed = payload.result;
    if (!hasPagesWriteConfirmation(confirmed, normalizedProjectName, body)) {
      const latest = await this.cloudflareClient.get(
        `accounts/${resolved.accountId}/pages/projects/${encodeURIComponent(normalizedProjectName)}`
      );
      confirmed = latest.result;
      if (!hasPagesWriteConfirmation(confirmed, normalizedProjectName, body)) {
        throw new HttpError(502, "Cloudflare Pages 构建配置写入结果未确认，请重新读取后重试。");
      }
    }

    return {
      accountId: resolved.accountId,
      item: normalizePagesProject(confirmed),
    };
  }

  async getD1Database(accountId, databaseId) {
    assertCloudflareResourceId(databaseId, "D1 数据库 ID");
    const payload = await this.cloudflareClient.get(`accounts/${accountId}/d1/database/${databaseId}`);

    return normalizeD1Database(payload.result || {});
  }

  async queryD1(accountId = "", databaseId = "", input = {}, options = {}) {
    return this.executeD1Query(accountId, databaseId, input, options);
  }

  async executeD1Query(accountId = "", databaseId = "", input = {}, options = {}) {
    const resolved = await this.resolveAccountId(accountId);
    assertCloudflareResourceId(databaseId, "D1 数据库 ID");
    const sql = String(input.sql || "").trim();

    if (!sql || sql.length > 10000) {
      throw new HttpError(400, "SQL 不能为空，且长度不能超过 10000");
    }

    assertD1SqlAllowed(sql, { allowMutations: Boolean(options.allowMutations) });

    const payload = await this.cloudflareClient.post(
      `accounts/${resolved.accountId}/d1/database/${databaseId}/query`,
      {
        sql,
        params: Array.isArray(input.params) ? input.params : [],
      }
    );
    const results = Array.isArray(payload.result) ? payload.result : [payload.result || {}];
    if (results.length === 0) {
      throw new HttpError(502, "Cloudflare D1 查询结果返回格式异常。");
    }

    return {
      accountId: resolved.accountId,
      databaseId,
      results: results.map(normalizeD1QueryResult),
    };
  }

  async listD1Tables(accountId, databaseId) {
    const payload = await this.executeD1Query(accountId, databaseId, {
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    });

    return payload.results.flatMap((result) =>
      result.results.map((row) => String(row.name || "")).filter(Boolean)
    );
  }

  async getR2Bucket(accountId, bucketName) {
    const normalizedBucketName = definitions.r2.normalizeId(bucketName);
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/r2/buckets/${normalizedBucketName}`
    );

    return normalizeR2Bucket(payload.result);
  }

  async listR2Objects(accountId, bucketName, options = {}) {
    const normalizedBucketName = definitions.r2.normalizeId(bucketName);
    const objects = await this.listResourceItems({
      listPath: () => `accounts/${accountId}/r2/buckets/${normalizedBucketName}/objects`,
      listKeys: ["objects"],
      listQuery: { prefix: options.prefix, delimiter: options.delimiter },
      perPage: options.perPage || 50,
    }, accountId);

    return objects.map(normalizeR2Object);
  }

  async putR2Object(accountId = "", bucketName = "", input = {}) {
    const normalizedBucketName = definitions.r2.normalizeId(bucketName);
    const key = assertR2ObjectKey(input.key);
    const resolved = await this.resolveAccountId(accountId);
    const content = String(input.content ?? "");
    const response = await this.cloudflareClient.putRaw(
      `accounts/${resolved.accountId}/r2/buckets/${normalizedBucketName}/objects/${encodeR2ObjectKey(key)}`,
      content,
      {
        "Content-Type": String(input.contentType || "application/octet-stream"),
      },
      { sensitive: true }
    );
    const payload = await readResourceWriteResponse(response, "R2");
    if (!payload.result || typeof payload.result !== "object" || Array.isArray(payload.result) ||
        (payload.result.etag !== undefined && typeof payload.result.etag !== "string")) {
      throw new HttpError(502, "Cloudflare R2 上传元数据返回格式异常。");
    }
    const etag = payload.result.etag || "";

    return {
      accountId: resolved.accountId,
      bucketName: normalizedBucketName,
      key,
      etag,
    };
  }

  async deleteR2Object(accountId = "", bucketName = "", key = "") {
    const normalizedBucketName = definitions.r2.normalizeId(bucketName);
    const normalizedKey = assertR2ObjectKey(key);
    const resolved = await this.resolveAccountId(accountId);

    await this.cloudflareClient.deleteAny(
      `accounts/${resolved.accountId}/r2/buckets/${normalizedBucketName}/objects/${encodeR2ObjectKey(normalizedKey)}`
    );

    return { accountId: resolved.accountId, bucketName: normalizedBucketName, key: normalizedKey };
  }

  async getKvNamespace(accountId, namespaceId) {
    assertCloudflareResourceId(namespaceId, "KV 命名空间 ID");
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/storage/kv/namespaces/${namespaceId}`
    );

    return normalizeKvNamespace(payload.result);
  }

  async listKvKeys(accountId, namespaceId, options = {}) {
    const page = await this.listKvKeysPage(accountId, namespaceId, options);
    return page.keys;
  }

  async listKvKeysPage(accountId, namespaceId, options = {}) {
    assertCloudflareResourceId(namespaceId, "KV 命名空间 ID");

    if (options.cursor !== undefined && typeof options.cursor !== "string") {
      throw new HttpError(400, "KV 分页 cursor 必须是字符串");
    }

    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/storage/kv/namespaces/${namespaceId}/keys`,
      {
        prefix: options.prefix,
        cursor: options.cursor,
        limit: Math.min(options.limit || 50, 50),
      }
    );
    const keys = listFromPayload(payload, ["keys"]);
    const cursor = payload.result_info?.cursor;

    if (!keys || (cursor !== undefined && typeof cursor !== "string")) {
      throw new HttpError(502, "Cloudflare KV Key 分页返回格式异常");
    }

    if (cursor && cursor === options.cursor) {
      throw new HttpError(502, "Cloudflare KV 返回重复 cursor，已停止加载");
    }

    return { keys: keys.map(normalizeKvKey), cursor: cursor || "" };
  }

  async getKvValue(accountId = "", namespaceId = "", key = "") {
    const normalizedKey = assertKvKey(key);
    assertCloudflareResourceId(namespaceId, "KV 命名空间 ID");
    const resolved = await this.resolveAccountId(accountId);
    const response = await this.cloudflareClient.getRaw(
      `accounts/${resolved.accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(normalizedKey)}`,
      {},
      { Accept: "text/plain,*/*" }
    );

    const bytes = await readKvValueBytes(response);
    let value;

    try {
      value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new HttpError(415, "该 KV Value 不是有效的 UTF-8 文本，无法使用文本编辑器读取");
    }

    return {
      accountId: resolved.accountId,
      namespaceId,
      key: normalizedKey,
      value,
      contentType: response.headers.get("content-type") || "",
    };
  }

  async putKvValue(accountId = "", namespaceId = "", input = {}) {
    const key = assertKvKey(input.key);
    assertCloudflareResourceId(namespaceId, "KV 命名空间 ID");
    const value = String(input.value ?? "");

    if (!isWellFormedUnicode(value)) {
      throw new HttpError(400, "KV Value 必须是有效的 Unicode 字符串");
    }

    if (Buffer.byteLength(value, "utf8") > maxKvValueBytes) {
      throw kvValueTooLargeError();
    }

    const resolved = await this.resolveAccountId(accountId);
    const response = await this.cloudflareClient.putRaw(
      `accounts/${resolved.accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(key)}`,
      value,
      { "Content-Type": "text/plain; charset=utf-8" },
      { sensitive: true }
    );
    await readResourceWriteResponse(response, "KV");

    return { accountId: resolved.accountId, namespaceId, key };
  }

  async deleteKvValue(accountId = "", namespaceId = "", key = "") {
    const normalizedKey = assertKvKey(key);
    assertCloudflareResourceId(namespaceId, "KV 命名空间 ID");
    const resolved = await this.resolveAccountId(accountId);
    await this.cloudflareClient.deleteAny(
      `accounts/${resolved.accountId}/storage/kv/namespaces/${namespaceId}/values/${encodeURIComponent(normalizedKey)}`
    );

    return { accountId: resolved.accountId, namespaceId, key: normalizedKey };
  }

  async getTunnel(accountId, tunnelId) {
    assertCloudflareResourceId(tunnelId, "Tunnel ID");
    const payload = await this.cloudflareClient.get(`accounts/${accountId}/cfd_tunnel/${tunnelId}`);

    return normalizeTunnel(payload.result);
  }

  async getTunnelConfiguration(accountId, tunnelId) {
    assertCloudflareResourceId(tunnelId, "Tunnel ID");
    const payload = await this.cloudflareClient.get(
      `accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`
    );
    return normalizeTunnelConfiguration(
      payload?.result,
      "Cloudflare Tunnel 配置返回格式异常，请重新读取后再编辑。"
    );
  }

  async updateTunnelConfiguration(accountId = "", tunnelId = "", input = {}) {
    assertCloudflareResourceId(tunnelId, "Tunnel ID");
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new HttpError(400, "请提供完整的 Tunnel 配置对象。");
    }
    const config = Object.hasOwn(input, "config")
      ? input.config
      : {
          ingress: input.ingress,
          warp_routing: input.warpRouting || input.warp_routing || { enabled: false },
        };

    if (!config || typeof config !== "object" || Array.isArray(config) ||
        !Array.isArray(config.ingress)) {
      throw new HttpError(400, "Tunnel ingress 配置必须是数组");
    }

    const resolved = await this.resolveAccountId(accountId);
    const payload = await this.cloudflareClient.put(
      `accounts/${resolved.accountId}/cfd_tunnel/${tunnelId}/configurations`,
      { config },
      { sensitive: true }
    );
    const configuration = normalizeTunnelConfiguration(
      payload?.result,
      "Cloudflare Tunnel 配置写入结果未确认，请重新读取后再编辑。"
    );

    return {
      accountId: resolved.accountId,
      tunnelId,
      configuration,
    };
  }

  async getTunnelToken(accountId = "", tunnelId = "") {
    const resolved = await this.resolveAccountId(accountId);
    assertCloudflareResourceId(tunnelId, "Tunnel ID");
    const payload = await this.cloudflareClient.get(
      `accounts/${resolved.accountId}/cfd_tunnel/${tunnelId}/token`
    );

    if (typeof payload.result !== "string" || !payload.result.trim()) {
      throw new HttpError(502, "Cloudflare Tunnel Token 返回格式异常。");
    }

    return { accountId: resolved.accountId, tunnelId, token: payload.result };
  }
}
