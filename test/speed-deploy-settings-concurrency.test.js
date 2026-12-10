import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createContainer } from "../src/bootstrap.js";
import { createConfig } from "../src/config/env.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

const zoneId = "a".repeat(32);
const otherZone = "e".repeat(32);
const accessId = "b".repeat(32);
const fallbackId = "c".repeat(32);
const input = {
  zoneName: "example.com", accessDomain: "cdn.example.com", targetDomain: "source.example.net",
  fallbackOrigin: "fallback.example.com", optimizedDomain: "preferred.example.net",
};
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

async function fixture(t, { failDeploy = true, failRestore = false, failAccessUpdate = false,
  blockValue = "strict", blockRestore = false, blockWorkerDnsUpdate = false, existingAccess = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "panel-speed-settings-"));
  const container = createContainer(createConfig({ DATA_DIR: directory }));
  t.after(async () => {
    container.sqliteStore.close();
    await removeTempDir(directory);
  });
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const restoreEntered = Promise.withResolvers();
  const releaseRestore = Promise.withResolvers();
  const workerDnsUpdateEntered = Promise.withResolvers();
  const releaseWorkerDnsUpdate = Promise.withResolvers();
  const writes = [];
  const ssl = new Map([[zoneId, "full"], [otherZone, "full"]]);
  const records = new Map([[fallbackId, {
    id: fallbackId, type: "A", name: input.fallbackOrigin,
    content: "127.0.0.1", ttl: 1, proxied: true, proxiable: true,
  }]]);
  if (existingAccess) records.set(accessId, {
    id: accessId, type: "CNAME", name: input.accessDomain, content: "before.example.net",
    ttl: 300, proxied: true, proxiable: true, comment: "before", tags: [],
  });
  let blocked = false;
  let fallback = "";
  let hostname = null;
  let deploymentFailed = false;
  const routes = new Map();
  const response = (result) => Response.json({ success: true, result, result_info: { total_pages: 1 } });
  const failure = (message) => Response.json({ success: false, errors: [{ message }] }, { status: 403 });
  container.cloudflareClient.setCredentials({ authType: "api_token", apiToken: "speed-concurrency-test-token" });
  container.cloudflareClient.fetchImpl = async (url, options) => {
    const segments = new URL(url).pathname.split("/").filter(Boolean);
    const index = segments.indexOf("zones");
    const zone = segments[index + 1].toLowerCase();
    const endpoint = segments.slice(index + 2).join("/");
    const body = options.body ? JSON.parse(options.body) : null;
    const method = options.method;
    if (method !== "GET") writes.push({ zone, endpoint, method, body });

    if (endpoint === "settings/ssl") {
      if (method === "PATCH") {
        if (!blocked && body.value === blockValue) {
          blocked = true;
          entered.resolve();
          await release.promise;
        }
        if (deploymentFailed && body.value === "full") {
          if (blockRestore) {
            restoreEntered.resolve();
            await releaseRestore.promise;
          }
          if (failRestore) return failure("SSL restore denied");
        }
        ssl.set(zone, body.value);
      }
      return response({ id: "ssl", value: ssl.get(zone), editable: true });
    }
    if (method === "GET" && endpoint.startsWith("settings/")) {
      const id = segments.at(-1);
      return response({ id, value: id === "min_tls_version" ? "1.2" : "off", editable: true });
    }
    if (endpoint === "custom_hostnames/fallback_origin") {
      if (method === "PUT") {
        if (failDeploy) {
          deploymentFailed = true;
          return failure("fallback denied");
        }
        fallback = body.origin;
      }
      if (method === "DELETE") fallback = "";
      return response({ origin: fallback, status: "active" });
    }
    if (endpoint === "custom_hostnames") {
      if (method === "POST") hostname = { id: "hostname-1", ...body, status: "pending" };
      return response(method === "GET" ? (hostname ? [hostname] : []) : hostname);
    }
    if (endpoint === "dns_records") {
      if (method === "GET") return response([...records.values()]);
      const created = { id: records.has(accessId) ? "d".repeat(32) : accessId, ...body };
      records.set(created.id, created);
      return response(created);
    }
    if (endpoint === "workers/routes") {
      if (method === "GET") return response([...routes.values()]);
      const route = { id: "route-1", ...body };
      routes.set(route.id, route);
      return response(route);
    }
    if (endpoint.startsWith("workers/routes/") && method === "DELETE") {
      routes.delete(segments.at(-1));
      return response({ id: segments.at(-1) });
    }
    if (endpoint.startsWith("dns_records/") && method === "PATCH") {
      const id = segments.at(-1);
      if (blockWorkerDnsUpdate && body.comment === "Worker 优选域名") {
        workerDnsUpdateEntered.resolve();
        await releaseWorkerDnsUpdate.promise;
      }
      if (failAccessUpdate && body.content === input.optimizedDomain) return failure("DNS update denied");
      const updated = { ...records.get(id), ...body };
      records.set(id, updated);
      return response(updated);
    }
    if (endpoint.startsWith("dns_records/") && method === "DELETE") {
      records.delete(segments.at(-1));
      return response({ id: segments.at(-1) });
    }
    if (!endpoint && method === "GET") return response({ id: zone, name: input.zoneName });
    throw new Error(`Unexpected request: ${method} ${endpoint}`);
  };
  container.automationService.getState = async (zone) => ({
    settings: { ssl: { value: ssl.get(zone.toLowerCase()) } }, warnings: [],
  });
  return { ...container, ssl, writes, records, routes, entered: entered.promise, release: release.resolve,
    restoreEntered: restoreEntered.promise, releaseRestore: releaseRestore.resolve,
    workerDnsUpdateEntered: workerDnsUpdateEntered.promise, releaseWorkerDnsUpdate: releaseWorkerDnsUpdate.resolve };
}

for (const service of ["sslSettingsService", "automationService"]) {
  for (const failDeploy of [true, false]) {
    test(`${service} saves wait for speed deploy ${failDeploy ? "compensation" : "success"}`, async (t) => {
      const api = await fixture(t, { failDeploy });
      const first = api.speedDeployService.deploy(zoneId, input).catch((error) => error);
      await api.entered;
      const later = api[service].updateSettings(zoneId.toUpperCase(), { ssl: "flexible" });
      await nextTurn();
      const writesWhileBlocked = api.writes.filter(({ endpoint }) => endpoint === "settings/ssl").length;
      api.release();
      const [deployment, saved] = await Promise.all([first, later]);
      assert.equal(writesWhileBlocked, 1, "later SSL writes must wait for deployment and rollback");
      assert.equal(api.ssl.get(zoneId), "flexible");
      assert.equal(saved.settings.ssl.value, "flexible");
      if (failDeploy) {
        assert.equal(deployment.statusCode, 403);
        assert.deepEqual([...api.records.keys()], [fallbackId]);
      } else {
        assert.equal(deployment.sslSetting.value, "strict");
      }
    });
  }
}

test("speed deploy reads its rollback snapshot after an earlier SSL save settles", async (t) => {
  const api = await fixture(t, { blockValue: "flexible" });
  const first = api.sslSettingsService.updateSettings(zoneId, { ssl: "flexible" });
  await api.entered;
  const later = api.speedDeployService.deploy(zoneId.toUpperCase(), input).catch((error) => error);
  await nextTurn();
  const writesWhileBlocked = api.writes.length;
  api.release();
  const [saved, deployment] = await Promise.all([first, later]);
  assert.equal(writesWhileBlocked, 1, "deployment must wait before taking its snapshot or writing DNS");
  assert.equal(saved.settings.ssl.value, "flexible");
  assert.equal(deployment.statusCode, 403);
  assert.equal(api.ssl.get(zoneId), "flexible", "rollback preserves the settled SSL value");
});

test("speed deploy holds the settings queue through a pending and failed SSL restoration", async (t) => {
  const api = await fixture(t, { blockRestore: true, failRestore: true });
  const first = api.speedDeployService.deploy(zoneId, input).catch((error) => error);
  await api.entered;
  api.release();
  await api.restoreEntered;
  const later = api.sslSettingsService.updateSettings(zoneId, { ssl: "flexible" });
  await nextTurn();
  const valuesWhileRestoring = api.writes.filter(({ endpoint }) => endpoint === "settings/ssl").map(({ body }) => body.value);
  api.releaseRestore();
  const [deployment, saved] = await Promise.all([first, later]);
  assert.deepEqual(valuesWhileRestoring, ["strict", "full"]);
  assert.match(deployment.message, /SSL.*restore denied/);
  assert.equal(saved.settings.ssl.value, "flexible");
  assert.equal(api.ssl.get(zoneId), "flexible");
  assert.deepEqual([...api.records.keys()], [fallbackId]);
});

test("an unrelated Zone SSL save proceeds while speed deploy is blocked", async (t) => {
  const api = await fixture(t);
  const first = api.speedDeployService.deploy(zoneId, input).catch((error) => error);
  await api.entered;
  const parallel = await api.sslSettingsService.updateSettings(otherZone, { ssl: "flexible" });
  api.release();
  const deployment = await first;
  assert.equal(parallel.settings.ssl.value, "flexible");
  assert.equal(deployment.statusCode, 403);
  assert.equal(api.ssl.get(zoneId), "full");
  assert.equal(api.ssl.get(otherZone), "flexible");
});

test("a queued speed deployment cannot overtake a later SSL settings save", async (t) => {
  const api = await fixture(t, { failDeploy: false });
  const first = api.speedDeployService.deploy(zoneId, input);
  await api.entered;
  const second = api.speedDeployService.deploy(zoneId, { ...input, accessDomain: "next.example.com" });
  const later = api.sslSettingsService.updateSettings(zoneId, { ssl: "flexible" });
  api.release();
  await Promise.all([first, second, later]);
  assert.equal(api.ssl.get(zoneId), "flexible");
  assert.deepEqual(api.writes.filter(({ endpoint }) => endpoint === "settings/ssl").map(({ body }) => body.value),
    ["strict", "strict", "flexible"]);
});

for (const existingAccess of [false, true]) {
test(`Worker preferred route cannot take over ${existingAccess ? "existing" : "new"} speed-managed DNS`, async (t) => {
  const api = await fixture(t, { existingAccess });
  const deployment = api.speedDeployService.deploy(zoneId, input).catch((error) => error);
  await api.entered;
  const preferred = await api.workersService.createPreferredRoute(zoneId, {
    zoneName: input.zoneName, scriptName: "demo", pattern: `${input.accessDomain}/*`,
    preferredHostname: "worker.example.net",
  }).catch((error) => error);
  api.release();
  const failure = await deployment;
  assert.equal(failure.statusCode, 403);
  assert.equal(preferred.statusCode, 409);
  assert.match(preferred.message, /一键加速管理/);
  assert.deepEqual([...api.routes.keys()], []);
  if (existingAccess) {
    assert.equal(api.records.get(accessId)?.content, "before.example.net");
    assert.equal(api.records.get(accessId)?.comment, "before");
  } else {
    assert.equal(api.records.has(accessId), false);
  }
  assert.equal(api.ssl.get(zoneId), "full");
});
}

test("failed speed deployment does not overwrite a third-party edit to an existing DNS record", async (t) => {
  const api = await fixture(t, { existingAccess: true });
  const deployment = api.speedDeployService.deploy(zoneId, input).catch((error) => error);
  await api.entered;
  const edited = await api.dnsRecordsService.updateRecord(zoneId, accessId, {
    type: "CNAME", name: input.accessDomain, content: "worker.example.net", ttl: 1,
    proxied: false, comment: "Worker 优选域名",
  });
  api.release();
  const failure = await deployment;
  assert.equal(failure.statusCode, 403);
  assert.equal(api.records.get(accessId)?.content, edited.content);
  assert.equal(api.records.get(accessId)?.comment, edited.comment);
  assert.match(failure.message, /DNS.*已发生变化/);
});

test("failed existing DNS update skips compensation when the original snapshot is still current", async (t) => {
  const api = await fixture(t, { existingAccess: true, failAccessUpdate: true });
  const failure = await api.speedDeployService.deploy(zoneId, input).catch((error) => error);

  assert.equal(failure.statusCode, 403);
  assert.equal(failure.message, "DNS update denied");
  assert.equal(api.records.get(accessId)?.content, "before.example.net");
  assert.equal(api.writes.filter(({ endpoint, method }) =>
    endpoint === `dns_records/${accessId}` && method === "PATCH").length, 1);
});

test("Worker preferred route rejects a speed-managed DNS record while deployment is pending", async (t) => {
  const api = await fixture(t);
  const deployment = api.speedDeployService.deploy(zoneId, input).catch((error) => error);
  await api.entered;

  const worker = api.workersService.createPreferredRoute(zoneId, {
    zoneName: input.zoneName, scriptName: "demo", pattern: `${input.accessDomain}/*`,
    preferredHostname: "worker.example.net",
  }).catch((error) => error);
  const workerFailure = await worker;

  assert.equal(workerFailure.statusCode, 409);
  assert.match(workerFailure.message, /一键加速管理/);
  assert.deepEqual([...api.routes.keys()], []);
  assert.equal(api.records.get(accessId)?.content, input.optimizedDomain);
  assert.equal(api.records.get(accessId)?.comment, "一键加速优选域名");

  api.release();
  const deploymentFailure = await deployment;
  assert.equal(deploymentFailure.statusCode, 403);
  assert.equal(api.records.has(accessId), false);
});

test("Worker preferred route rejects a speed-managed DNS record after deployment succeeds", async (t) => {
  const api = await fixture(t, { failDeploy: false });
  const deployment = api.speedDeployService.deploy(zoneId, input);
  await api.entered;
  api.release();
  await deployment;

  const workerFailure = await api.workersService.createPreferredRoute(zoneId, {
    zoneName: input.zoneName, scriptName: "demo", pattern: `${input.accessDomain}/*`,
    preferredHostname: "worker.example.net",
  }).catch((error) => error);

  assert.equal(workerFailure.statusCode, 409);
  assert.match(workerFailure.message, /一键加速管理/);
  assert.deepEqual([...api.routes.keys()], []);
  assert.equal(api.records.get(accessId)?.content, input.optimizedDomain);
  assert.equal(api.records.get(accessId)?.comment, "一键加速优选域名");
});

test("Worker preferred route still rewrites a user-owned CNAME", async (t) => {
  const api = await fixture(t, { existingAccess: true });
  const preferred = await api.workersService.createPreferredRoute(zoneId, {
    zoneName: input.zoneName, scriptName: "demo", pattern: `${input.accessDomain}/*`,
    preferredHostname: "worker.example.net",
  });

  assert.equal(api.records.get(accessId)?.content, "worker.example.net");
  assert.equal(api.records.get(accessId)?.comment, "Worker 优选域名");
  assert.ok(api.routes.has(preferred.route.id));
});

test("speed deploy preserves a Worker DNS update that acquired the record lock first", async (t) => {
  const api = await fixture(t, { existingAccess: true, blockWorkerDnsUpdate: true });
  const worker = api.workersService.createPreferredRoute(zoneId, {
    zoneName: input.zoneName, scriptName: "demo", pattern: `${input.accessDomain}/*`,
    preferredHostname: "worker.example.net",
  });
  await api.workerDnsUpdateEntered;

  const deployment = api.speedDeployService.deploy(zoneId, input).catch((error) => error);
  await nextTurn();
  api.releaseWorkerDnsUpdate();
  const [preferred, failure] = await Promise.all([worker, deployment]);

  assert.equal(api.records.get(accessId)?.content, "worker.example.net");
  assert.equal(api.records.get(accessId)?.comment, "Worker 优选域名");
  assert.ok(api.routes.has(preferred.route.id));
  assert.equal(failure.statusCode, 409);
  assert.match(failure.message, /DNS.*已发生变化/);
  assert.equal(api.ssl.get(zoneId), "full");
});

for (const [field, value] of [["content", "manual.example.net"], ["comment", "user configuration"], ["ttl", 300], ["proxied", true]]) {
  test(`failed speed deployment preserves its created DNS after a later ${field} edit`, async (t) => {
    const api = await fixture(t);
    const deployment = api.speedDeployService.deploy(zoneId, input).catch((error) => error);
    await api.entered;
    const before = api.records.get(accessId);
    const edited = await api.dnsRecordsService.updateRecord(zoneId, accessId, { ...before, [field]: value });
    api.release();
    const failure = await deployment;
    assert.equal(failure.statusCode, 403);
    assert.equal(api.records.get(accessId)?.[field], edited[field]);
    assert.match(failure.message, /DNS.*已发生变化/);
    assert.equal(api.ssl.get(zoneId), "full");
  });
}
