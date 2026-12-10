import { listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import assert from "node:assert/strict";

import { HttpError } from "../src/lib/http-error.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

import {
  allocatePanelPort,
  preparePanelTestEnvironment,
} from "./helpers/panel-test-environment.js";

async function listen(server) {
  const port = await listenOnFetchSafePort(server);
  return `http://127.0.0.1:${port}`;
}

async function waitForHttp(url) {
  const deadline = Date.now() + 3_000;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);

      if (response.ok) {
        return;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  throw new Error(`Timed out waiting for ${url}`);
}

function startPanel(env) {
  const prepared = preparePanelTestEnvironment(env);
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ...prepared.env },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const output = [];
  child.stdout.on("data", (chunk) => output.push(chunk.toString()));
  child.stderr.on("data", (chunk) => output.push(chunk.toString()));

  return {
    child,
    output,
    async stop() {
      child.kill();
      await once(child, "exit").catch(() => {});
      prepared.cleanup();
    },
  };
}

function makeJsonResponse(response, statusCode, payload) {
  response.writeHead(statusCode, { "Content-Type": "application/json" });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(chunk);
  }

  const text = Buffer.concat(chunks).toString("utf8");

  if (!text) {
    return null;
  }

  return JSON.parse(text);
}

function createDeveloperResourcesMock({ accountId, requests }) {
  return createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const body = await readJsonBody(request);
    requests.push({
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
      body,
    });

    if (request.method === "GET" && url.pathname === "/accounts") {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: [{ id: accountId, name: "Test Account", type: "standard" }],
        result_info: { page: 1, per_page: 50, total_pages: 1, total_count: 1 },
      });
      return;
    }

    if (request.method === "GET" && url.pathname === `/accounts/${accountId}/pages/projects`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: [
          {
            id: "pages-id",
            name: "docs-site",
            production_branch: "main",
            subdomain: "docs-site.pages.dev",
            created_on: "2026-01-01T00:00:00Z",
            latest_deployment: { id: "deploy-1", latest_stage: { status: "success" } },
          },
        ],
        result_info: { page: 1, per_page: 50, total_pages: 1, total_count: 1 },
      });
      return;
    }

    if (request.method === "POST" && url.pathname === `/accounts/${accountId}/pages/projects`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: {
          id: "pages-new",
          name: body.name,
          production_branch: body.production_branch,
          subdomain: `${body.name}.pages.dev`,
        },
      });
      return;
    }

    if (request.method === "DELETE" && url.pathname === `/accounts/${accountId}/pages/projects/docs-site`) {
      response.writeHead(204);
      response.end();
      return;
    }

    if (request.method === "GET" && url.pathname === `/accounts/${accountId}/d1/database`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: [
          {
            uuid: "d1-database-id",
            name: "app-db",
            version: "production",
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        result_info: { page: 1, per_page: 50, total_pages: 1, total_count: 1 },
      });
      return;
    }

    if (request.method === "POST" && url.pathname === `/accounts/${accountId}/d1/database`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: { uuid: "d1-created-id", name: body.name },
      });
      return;
    }

    if (request.method === "DELETE" && url.pathname === `/accounts/${accountId}/d1/database/d1-database-id`) {
      response.writeHead(204);
      response.end();
      return;
    }

    if (request.method === "POST" && url.pathname === `/accounts/${accountId}/d1/database/d1-database-id/query`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: [
          {
            success: true,
            results: [{ sql: body.sql }],
            meta: { rows_read: 1, rows_written: 0 },
          },
        ],
      });
      return;
    }

    if (request.method === "GET" && url.pathname === `/accounts/${accountId}/r2/buckets`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: { buckets: [{ name: "assets-bucket", creation_date: "2026-01-01T00:00:00Z" }] },
      });
      return;
    }

    if (request.method === "POST" && url.pathname === `/accounts/${accountId}/r2/buckets`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: { name: body.name, jurisdiction: body.jurisdiction },
      });
      return;
    }

    if (request.method === "DELETE" && url.pathname === `/accounts/${accountId}/r2/buckets/assets-bucket`) {
      response.writeHead(204);
      response.end();
      return;
    }

    if (request.method === "GET" && url.pathname === `/accounts/${accountId}/storage/kv/namespaces`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: [{ id: "kv_namespace_id", title: "APP_CACHE" }],
        result_info: { page: 1, per_page: 50, total_pages: 1, total_count: 1 },
      });
      return;
    }

    if (request.method === "POST" && url.pathname === `/accounts/${accountId}/storage/kv/namespaces`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: { id: "kv-created-id", title: body.title },
      });
      return;
    }

    if (request.method === "DELETE" && url.pathname === `/accounts/${accountId}/storage/kv/namespaces/kv_namespace_id`) {
      response.writeHead(204);
      response.end();
      return;
    }

    if (request.method === "GET" && url.pathname === `/accounts/${accountId}/cfd_tunnel`) {
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: [
          {
            id: "tunnel_id",
            name: "office-tunnel",
            config_src: "cloudflare",
            connections: [{ is_pending_reconnect: false }],
          },
        ],
        result_info: { page: 1, per_page: 50, total_pages: 1, total_count: 1 },
      });
      return;
    }

    if (request.method === "POST" && url.pathname === `/accounts/${accountId}/cfd_tunnel`) {
      assert.equal(typeof body.tunnel_secret, "string");
      assert.ok(body.tunnel_secret.length > 20);
      makeJsonResponse(response, 200, {
        success: true,
        errors: [],
        messages: [],
        result: { id: "tunnel-created-id", name: body.name, config_src: body.config_src },
      });
      return;
    }

    if (request.method === "DELETE" && url.pathname === `/accounts/${accountId}/cfd_tunnel/tunnel_id`) {
      response.writeHead(204);
      response.end();
      return;
    }

    makeJsonResponse(response, 404, {
      success: false,
      errors: [{ message: `${request.method} ${url.pathname} not mocked` }],
      messages: [],
      result: null,
    });
  });
}

test("manages developer platform resources through Cloudflare APIs", async () => {
  const accountId = "1".repeat(32);
  const requests = [];
  const cloudflareMock = createDeveloperResourcesMock({ accountId, requests });
  const mockUrl = await listen(cloudflareMock);
  const panelPort = await allocatePanelPort();
  const panel = startPanel({
    PORT: String(panelPort),
    CLOUDFLARE_API_BASE_URL: mockUrl,
    CLOUDFLARE_EMAIL: "admin@example.com",
    CLOUDFLARE_GLOBAL_API_KEY: "test-key",
  });

  try {
    await waitForHttp(`http://127.0.0.1:${panelPort}/`);

    const cases = [
      ["pages", "docs-site", { name: "new-pages", productionBranch: "main" }],
      ["d1", "d1-database-id", { name: "new-db" }],
      ["r2", "assets-bucket", { name: "new-bucket", jurisdiction: "default" }],
      ["kv", "kv_namespace_id", { name: "NEW_CACHE" }],
      ["tunnels", "tunnel_id", { name: "new-tunnel", configSrc: "cloudflare" }],
    ];

    for (const [type, deleteId, createBody] of cases) {
      const listResponse = await fetch(
        `http://127.0.0.1:${panelPort}/api/developer-resources/${type}`
      );
      const listPayload = await listResponse.json();

      assert.equal(listResponse.status, 200, type + ": " + JSON.stringify(listPayload));
      assert.equal(listPayload.resources.accountId, accountId);
      assert.equal(listPayload.resources.type, type);
      assert.equal(listPayload.resources.items.length, 1);

      const createResponse = await fetch(
        `http://127.0.0.1:${panelPort}/api/developer-resources/${type}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(createBody),
        }
      );
      const createPayload = await createResponse.json();

      assert.equal(createResponse.status, 201);
      assert.equal(createPayload.resource.type, type);

      const deleteResponse = await fetch(
        `http://127.0.0.1:${panelPort}/api/developer-resources/${type}/${deleteId}`,
        { method: "DELETE" }
      );
      const deletePayload = await deleteResponse.json();

      assert.equal(deleteResponse.status, 200);
      assert.equal(deletePayload.id, deleteId);
    }

    assert.ok(
      requests.some(
        (request) =>
          request.method === "GET" &&
          request.path === `/accounts/${accountId}/pages/projects` &&
          request.query.per_page === "10"
      )
    );
    assert.ok(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === `/accounts/${accountId}/r2/buckets` &&
          request.body.name === "new-bucket"
      )
    );
    assert.ok(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === `/accounts/${accountId}/cfd_tunnel` &&
          request.body.tunnel_secret
      )
    );
  } finally {
    await panel.stop();
    cloudflareMock.close();
  }
});

test("renders developer resource pages and Worker template library", async () => {
  const [{ state, resetDeveloperResourcesState }, { renderDeveloperResourcesView }] =
    await Promise.all([
      import("../public/js/state.js"),
      import("../public/js/views/developer-resources-view.js"),
    ]);

  const app = { className: "", innerHTML: "" };
  global.document = {
    querySelector(selector) {
      assert.equal(selector, "#app");
      return app;
    },
  };

  resetDeveloperResourcesState();
  state.connected = true;
  state.mainSection = "r2";
  state.view = "domains";
  state.sessionEmail = "admin@example.com";
  state.developerResourceLoadedType = "r2";
  state.developerResourceAccounts = [{ id: "1".repeat(32), name: "Test Account" }];
  state.developerResourceItems = [
    {
      id: "assets-bucket",
      name: "assets-bucket",
      badge: "R2",
      description: "assets-bucket bucket",
      meta: [["位置", "Auto"]],
    },
  ];

  renderDeveloperResourcesView();

  assert.match(app.innerHTML, /R2 存储桶/);
  assert.match(app.innerHTML, /新建存储桶/);
  assert.match(app.innerHTML, /assets-bucket/);
  assert.match(app.innerHTML, /查看和管理当前 Cloudflare 账号中的资源/);

  state.developerResourceNotice = "资源列表失败";
  state.workerTemplateNotice = "模板已保存";
  renderDeveloperResourcesView();
  assert.match(app.innerHTML, /资源列表失败/);
  assert.doesNotMatch(app.innerHTML, /模板已保存/);

  state.mainSection = "templates";
  state.workerTemplates = [
    {
      id: "custom-1",
      name: "自定义模板",
      category: "自定义",
      description: "测试模板",
      script: "export default {};",
      custom: true,
    },
  ];

  renderDeveloperResourcesView();

  assert.match(app.innerHTML, /Worker 脚本模板库/);
  assert.match(app.innerHTML, /Hello World/);
  assert.match(app.innerHTML, /自定义模板/);
  assert.match(app.innerHTML, /使用模板/);
  assert.match(app.innerHTML, /模板已保存/);
  assert.doesNotMatch(app.innerHTML, /资源列表失败/);
});

test("D1 SQL console defaults to read-only statements when enabled", async () => {
  const accountId = "1".repeat(32);
  const requests = [];
  const cloudflareMock = createDeveloperResourcesMock({ accountId, requests });
  const mockUrl = await listen(cloudflareMock);
  const panelPort = await allocatePanelPort();
  const panel = startPanel({
    PORT: String(panelPort),
    CLOUDFLARE_API_BASE_URL: mockUrl,
    CLOUDFLARE_EMAIL: "admin@example.com",
    CLOUDFLARE_GLOBAL_API_KEY: "test-key",
    ENABLE_D1_SQL_CONSOLE: "true",
  });

  try {
    await waitForHttp(`http://127.0.0.1:${panelPort}/`);

    const readResponse = await fetch(
      `http://127.0.0.1:${panelPort}/api/developer-resources/d1/d1-database-id/query`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql: "SELECT 42 AS answer" }),
      }
    );
    const readPayload = await readResponse.json();
    const writeResponse = await fetch(
      `http://127.0.0.1:${panelPort}/api/developer-resources/d1/d1-database-id/query`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql: "DROP TABLE users" }),
      }
    );
    const writePayload = await writeResponse.json();
    const writableCteResponse = await fetch(
      `http://127.0.0.1:${panelPort}/api/developer-resources/d1/d1-database-id/query`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sql: "WITH removed AS (DELETE FROM users RETURNING id) SELECT * FROM removed",
        }),
      }
    );
    const writableCtePayload = await writableCteResponse.json();

    assert.equal(readResponse.status, 200);
    assert.equal(readPayload.result.results[0].results[0].sql, "SELECT 42 AS answer");
    assert.equal(writeResponse.status, 403);
    assert.match(writePayload.error, /默认只允许/);
    assert.equal(writableCteResponse.status, 403);
    assert.match(writableCtePayload.error, /默认只允许/);
    assert.ok(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === `/accounts/${accountId}/d1/database/d1-database-id/query` &&
          request.body.sql === "SELECT 42 AS answer"
      )
    );
    assert.equal(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === `/accounts/${accountId}/d1/database/d1-database-id/query` &&
          request.body.sql === "DROP TABLE users"
      ),
      false
    );
    assert.equal(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === `/accounts/${accountId}/d1/database/d1-database-id/query` &&
          String(request.body.sql || "").includes("DELETE FROM users")
      ),
      false
    );
    for (const [sql, expectedStatus] of [
      ["WITH x AS (SELECT '--') DELETE FROM users RETURNING id", 403],
      ["WITH x AS (SELECT '/*') UPDATE users SET name='changed' RETURNING '*/'", 403],
      ["WITH x AS (SELECT '--') INSERT INTO users VALUES ('changed') RETURNING id", 403],
      ["SELECT '--'; DELETE FROM users;", 400],
    ]) {
      const countBefore = requests.length;
      const response = await fetch(
        `http://127.0.0.1:${panelPort}/api/developer-resources/d1/d1-database-id/query`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sql }),
        }
      );
      assert.equal(response.status, expectedStatus, sql);
      await response.json();
      assert.equal(requests.length, countBefore, "rejected SQL must not reach Cloudflare");
    }
  } finally {
    await panel.stop();
    cloudflareMock.close();
  }
});

test("D1 SQL mutations require the explicit mutation switch", async () => {
  const accountId = "1".repeat(32);
  const requests = [];
  const cloudflareMock = createDeveloperResourcesMock({ accountId, requests });
  const mockUrl = await listen(cloudflareMock);
  const panelPort = await allocatePanelPort();
  const panel = startPanel({
    PORT: String(panelPort),
    CLOUDFLARE_API_BASE_URL: mockUrl,
    CLOUDFLARE_EMAIL: "admin@example.com",
    CLOUDFLARE_GLOBAL_API_KEY: "test-key",
    ENABLE_D1_SQL_CONSOLE: "true",
    ENABLE_D1_SQL_MUTATIONS: "true",
  });

  try {
    await waitForHttp(`http://127.0.0.1:${panelPort}/`);

    const response = await fetch(
      `http://127.0.0.1:${panelPort}/api/developer-resources/d1/d1-database-id/query`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql: "DROP TABLE users" }),
      }
    );
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.result.results[0].results[0].sql, "DROP TABLE users");
    assert.ok(
      requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === `/accounts/${accountId}/d1/database/d1-database-id/query` &&
          request.body.sql === "DROP TABLE users"
      )
    );
  } finally {
    await panel.stop();
    cloudflareMock.close();
  }
});

test("KV and R2 object operations reject dot path segments before building Cloudflare requests", async () => {
  const accountId = "1".repeat(32);
  const requests = [];
  const cloudflareClient = {
    async get(path) {
      requests.push({ method: "GET", path });
      return { result: [{ id: accountId, name: "Test account", type: "standard" }] };
    },
    async deleteAny(path) {
      requests.push({ method: "DELETE", path });
      return { success: true };
    },
    async getRaw(path) {
      requests.push({ method: "GET RAW", path });
      return new Response("value");
    },
    async putRaw(path) {
      requests.push({ method: "PUT RAW", path });
      return path.includes("/storage/kv/")
        ? Response.json({ success: true, result: null })
        : Response.json({ success: true, result: { etag: "object-etag" } });
    },
  };
  const service = new DeveloperResourcesService({ cloudflareClient });
  const namespaceId = "2".repeat(32);
  const invalidKeys = [".", "..", "folder/../object"];

  for (const key of invalidKeys) {
    await assert.rejects(
      service.deleteKvValue(accountId, namespaceId, key),
      (error) => error instanceof HttpError && error.statusCode === 400
    );
    await assert.rejects(
      service.deleteR2Object(accountId, "assets-bucket", key),
      (error) => error instanceof HttpError && error.statusCode === 400
    );
  }

  await assert.rejects(
    service.getKvValue(accountId, namespaceId, "é".repeat(257)),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
  await assert.rejects(
    service.putR2Object(accountId, "assets-bucket", { key: "é".repeat(513), content: "test" }),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
  await assert.rejects(
    service.getKvValue(accountId, namespaceId, "\ud800"),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
  await assert.rejects(
    service.putR2Object(accountId, "assets-bucket", { key: "\udfff", content: "test" }),
    (error) => error instanceof HttpError && error.statusCode === 400
  );

  await assert.rejects(
    service.getKvValue(accountId, namespaceId, ".."),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
  await assert.rejects(
    service.putKvValue(accountId, namespaceId, { key: "..", value: "test" }),
    (error) => error instanceof HttpError && error.statusCode === 400
  );
  await assert.rejects(
    service.putR2Object(accountId, "assets-bucket", { key: "..", content: "test" }),
    (error) => error instanceof HttpError && error.statusCode === 400
  );

  assert.equal(requests.length, 0);

  await service.getKvValue(accountId, namespaceId, "é".repeat(256));
  await service.putR2Object(accountId, "assets-bucket", { key: "é".repeat(512), content: "test" });

  await service.putR2Object(accountId, "assets-bucket", {
    content: "safe test object",
    key: "folder/name with space.txt",
  });
  await service.deleteR2Object(accountId, "assets-bucket", "folder/name with space.txt");

  assert.ok(requests.some((request) =>
    request.method === "PUT RAW" &&
    request.path === `accounts/${accountId}/r2/buckets/assets-bucket/objects/folder/name%20with%20space.txt`
  ));
  assert.ok(requests.some((request) =>
    request.method === "DELETE" &&
    request.path === `accounts/${accountId}/r2/buckets/assets-bucket/objects/folder/name%20with%20space.txt`
  ));

  const paddedKey = "name ";
  const r2Put = await service.putR2Object(accountId, "assets-bucket", {
    content: "padded key",
    key: paddedKey,
  });
  const r2Delete = await service.deleteR2Object(accountId, "assets-bucket", paddedKey);
  const kvPut = await service.putKvValue(accountId, namespaceId, { key: paddedKey, value: "padded key" });
  const kvDelete = await service.deleteKvValue(accountId, namespaceId, paddedKey);

  assert.equal(r2Put.key, paddedKey);
  assert.equal(r2Delete.key, paddedKey);
  assert.equal(kvPut.key, paddedKey);
  assert.equal(kvDelete.key, paddedKey);
  assert.ok(requests.some((request) =>
    request.method === "PUT RAW" &&
    request.path === `accounts/${accountId}/r2/buckets/assets-bucket/objects/name%20`
  ));
  assert.ok(requests.some((request) =>
    request.method === "DELETE" &&
    request.path === `accounts/${accountId}/r2/buckets/assets-bucket/objects/name%20`
  ));
  assert.ok(requests.some((request) =>
    request.method === "PUT RAW" &&
    request.path === `accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/name%20`
  ));
  assert.ok(requests.some((request) =>
    request.method === "DELETE" &&
    request.path === `accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/name%20`
  ));
});

test("KV and R2 writes consume their JSON confirmations and retain uploaded metadata", async () => {
  const accountId = "1".repeat(32);
  const namespaceId = "2".repeat(32);
  const consumedPaths = [];
  const cloudflareClient = {
    async get() {
      return { result: [{ id: accountId, name: "Test account", type: "standard" }] };
    },
    async putRaw(path) {
      const response = Response.json({ success: true,
        result: path.includes("/storage/kv/") ? null : { etag: "object-etag" } });
      const readJson = response.json.bind(response);
      response.json = async () => {
        const payload = await readJson();
        assert.equal(response.bodyUsed, true);
        consumedPaths.push(path);
        return payload;
      };
      return response;
    },
  };
  const service = new DeveloperResourcesService({ cloudflareClient });

  const r2Result = await service.putR2Object(accountId, "assets-bucket", {
    content: "test",
    key: "object",
  });
  const kvResult = await service.putKvValue(accountId, namespaceId, {
    key: "value",
    value: "test",
  });

  assert.equal(r2Result.etag, "object-etag");
  assert.deepEqual(consumedPaths, [
    `accounts/${accountId}/r2/buckets/assets-bucket/objects/object`,
    `accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/value`,
  ]);
});

test("R2 upload form preserves leading and trailing spaces in object keys", async () => {
  const [{ state }, { createDeveloperResourcesActions }] = await Promise.all([
    import("../public/js/state.js"),
    import("../public/js/actions/developer-resources-actions.js"),
  ]);
  const originalFetch = global.fetch;
  const originalDocument = global.document;
  const originalFormData = global.FormData;
  const stateKeys = [
    "mainSection",
    "developerResourceActiveId",
    "developerResourceAccountId",
    "developerResourceAccounts",
    "developerResourceDetail",
    "developerResourceDetailLoading",
    "developerResourceDetailNotice",
    "developerResourceTunnelToken",
  ];
  const originalState = Object.fromEntries(stateKeys.map((key) => [key, state[key]]));
  const requests = [];

  global.FormData = class {
    get(name) {
      return name === "key" ? " name " : "payload";
    }
  };
  global.document = {
    querySelector(selector) {
      assert.equal(selector, "#r2-object-form");
      return {};
    },
  };
  global.fetch = async (url, options = {}) => {
    requests.push({ url, options });
    const payload = String(url).includes("/objects?") ? { result: {} } : { resource: {} };
    return new Response(JSON.stringify(payload), {
      headers: { "Content-Type": "application/json" },
    });
  };

  Object.assign(state, {
    mainSection: "r2",
    developerResourceActiveId: "assets-bucket",
    developerResourceAccountId: "account-id",
    developerResourceAccounts: [{ id: "account-id" }],
  });

  try {
    const actions = createDeveloperResourcesActions({ renderApp() {} });
    await actions.submitR2Object({ preventDefault() {} });

    assert.equal(JSON.parse(requests[0].options.body).key, " name ");
  } finally {
    global.fetch = originalFetch;
    global.document = originalDocument;
    global.FormData = originalFormData;
    Object.assign(state, originalState);
  }
});
