import assert from "node:assert/strict";
import test from "node:test";

import { createApp } from "../src/app.js";
import { createApiRouter } from "../src/routes/api-routes.js";
import { HttpError } from "../src/lib/http-error.js";

function controller(name, calls) {
  return new Proxy({}, {
    get(_target, method) {
      return async ({ params }) => {
        calls.push([name, method, params]);
        return { statusCode: 200, body: { controller: name, method, params } };
      };
    },
  });
}

function dependencies(calls) {
  const sharedController = controller("other", calls);
  return {
    analyticsController: sharedController,
    automationController: sharedController,
    cacheSettingsController: sharedController,
    certificatesController: sharedController,
    cloudflareAccountService: {
      resolveSelectedAccountId: () => "",
      getCredentials: () => null,
    },
    cloudflareClient: { withCredentials: (_credentials, callback) => callback() },
    credentialsController: sharedController,
    credentialSessionService: { getCredentials: () => null },
    developerResourcesController: sharedController,
    dnsRecordsController: sharedController,
    firewallRulesController: sharedController,
    operationHistoryController: sharedController,
    operationHistoryService: { shouldRecord: () => false },
    pageRulesController: sharedController,
    panelAuthService: { getSetupState: () => ({ setupRequired: false }), isConfigured: () => false },
    speedDeployController: sharedController,
    sslSettingsController: sharedController,
    workersController: controller("workers", calls),
    zonesController: sharedController,
  };
}

function makeRouter(calls) {
  return createApiRouter(dependencies(calls));
}

async function dispatch(router, method, pathname) {
  const url = new URL(pathname, "http://panel.test");
  const handler = router.match({
    method,
    headers: { host: "panel.test", origin: "http://panel.test" },
  }, url);
  if (!handler) return null;
  return handler({ request: { method, headers: { host: "panel.test", origin: "http://panel.test" } }, url });
}

test("Worker named queues uses script routes while queue listing has its own endpoint", async () => {
  const calls = [];
  const router = makeRouter(calls);

  for (const [method, expected] of [["GET", "get"], ["PUT", "update"], ["DELETE", "delete"]]) {
    const result = await dispatch(router, method, "/api/workers/queues");
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.controller, "workers");
    assert.equal(result.body.method, expected);
    assert.deepEqual({ ...result.body.params }, { scriptName: "queues" });
  }

  const queues = await dispatch(router, "GET", "/api/worker-queues");
  assert.equal(queues.body.controller, "workers");
  assert.equal(queues.body.method, "listQueues");
  assert.deepEqual(calls.map(([, method]) => method), ["get", "update", "delete", "listQueues"]);
});

test("API path detection recognizes uppercase prefixes even when no route matches", () => {
  const router = makeRouter([]);
  const url = new URL("/API/unknown-endpoint", "http://panel.test");

  assert.equal(router.match({ method: "GET" }, url), null);
  assert.equal(router.isApiPath(url), true);
});

test("unknown uppercase API paths return JSON 404 instead of static content", async () => {
  const app = createApp(dependencies([]));
  const response = {
    statusCode: 0,
    headers: {},
    body: "",
    writeHead(statusCode, headers) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
    },
  };

  await app({ method: "GET", url: "/API/unknown-endpoint", headers: { host: "panel.test" } }, response);

  assert.equal(response.statusCode, 404);
  assert.match(response.headers["Content-Type"], /application\/json/);
  assert.equal(typeof JSON.parse(response.body).error, "string");
});

test("unexpected HTTP errors stay in server logs while declared errors remain actionable", async () => {
  for (const error of [new Error("ENOENT: synthetic-private/panel.sqlite"), new HttpError(400, "参数无效")]) {
    const logs = [];
    const app = createApp({ ...dependencies([]),
      credentialsController: { setupStatus() { throw error; } },
      logger: { error(...args) { logs.push(args); } },
    });
    const response = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
    await app({ method: "GET", url: "/api/setup/status", headers: { host: "panel.test" } }, response);
    assert.equal(response.status, error instanceof HttpError ? 400 : 500);
    assert.deepEqual(response.body, { error: error instanceof HttpError ? "参数无效" : "服务暂时不可用" });
    assert.equal(logs.length, error instanceof HttpError ? 0 : 1);
    if (logs.length) assert.equal(logs[0].at(-1), error);
  }
});
