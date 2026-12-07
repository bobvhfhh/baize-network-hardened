import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountId = "1".repeat(32);
const workerName = "scheduled-worker";
const schedulePath = `accounts/${accountId}/workers/scripts/${workerName}/schedules`;
const existingCron = { cron: "*/5 * * * *", created_on: "2026-01-01T00:00:00Z", modified_on: "2026-01-02T00:00:00Z" };

function fixture({ getResult = { schedules: [existingCron] }, putResult = { schedules: [existingCron] }, getStatus = 200, putStatus = 200 } = {}) {
  const requests = [];
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-cron-contract-token",
    async fetchImpl(url, options) {
      const path = new URL(url).pathname.slice(1);
      requests.push({ method: options.method, path, body: options.body === undefined ? undefined : JSON.parse(options.body) });
      if (path === "accounts") return Response.json({ success: true, result: [{ id: accountId }] });
      if (path === schedulePath) {
        const status = options.method === "GET" ? getStatus : putStatus;
        if (status >= 400) return Response.json({ success: false, errors: [{ message: "schedule endpoint unavailable" }] }, { status });
        return Response.json({ success: true, result: options.method === "GET" ? getResult : putResult });
      }
      if (path.endsWith(`/workers/scripts/${workerName}`)) {
        return new Response('addEventListener("fetch", () => {});', { headers: { "Content-Type": "application/javascript" } });
      }
      if (path.endsWith("/settings")) return Response.json({ success: true, result: { bindings: [] } });
      if (path.endsWith("/subdomain")) return Response.json({ success: true, result: { enabled: true } });
      return Response.json({ success: true, result: [] });
    },
  });
  return { service: new WorkersService({ cloudflareClient: client }), requests };
}

const normalizedCron = { cron: existingCron.cron, createdOn: existingCron.created_on, modifiedOn: existingCron.modified_on };
const malformedResults = [null, "unavailable", 0, {}, { schedules: null }, { schedules: {} }, { schedules: "none" }, [null], ["*/5 * * * *"], [{}], [{ cron: 1 }], [{ cron: "   " }], [{ cron: "x".repeat(101) }], [{ cron: "*/5 * * * *", created_on: {} }]];

test("Worker Cron reads preserve official and legacy schedules arrays including a successful empty list", async () => {
  for (const getResult of [{ schedules: [existingCron] }, [existingCron]]) {
    const { service } = fixture({ getResult });
    assert.deepEqual(await service.listSchedules(accountId, workerName), [normalizedCron]);
  }
  for (const getResult of [{ schedules: [] }, []]) {
    const { service } = fixture({ getResult });
    assert.deepEqual(await service.listSchedules(accountId, workerName), []);
    const detail = await service.getWorker(workerName, accountId);
    assert.deepEqual(detail.schedules, []);
    assert.deepEqual(detail.warnings, []);
  }
});

test("Worker Cron malformed success results are failures rather than empty schedules", async () => {
  for (const getResult of malformedResults) {
    const { service } = fixture({ getResult });
    await assert.rejects(service.listSchedules(accountId, workerName), (error) => error.statusCode === 502, JSON.stringify(getResult));
  }
});

test("Worker detail distinguishes failed or malformed Cron reads from a successful empty list", async () => {
  for (const getStatus of [403, 404, 429, 503]) {
    const { service, requests } = fixture({ getStatus });
    const detail = await service.getWorker(workerName, accountId);
    assert.equal(detail.schedules, null);
    assert.match(detail.warnings.join(" "), /schedule endpoint unavailable/);
    assert.equal(detail.script, 'addEventListener("fetch", () => {});');
    assert.equal(requests.some(({ method }) => method !== "GET"), false);
  }
  const { service } = fixture({ getResult: {} });
  const detail = await service.getWorker(workerName, accountId);
  assert.equal(detail.schedules, null);
  assert.match(detail.warnings.join(" "), /Cron/);
});

test("Worker Cron writes send the official array body and read the confirmed replacement schedules", async () => {
  const { service, requests } = fixture();
  const result = await service.updateSchedules(accountId, workerName, { schedules: [" */5 * * * * "] });
  assert.deepEqual(requests.find(({ method }) => method === "PUT"), { method: "PUT", path: schedulePath, body: [{ cron: "*/5 * * * *" }] });
  assert.deepEqual(result, { accountId, schedules: [normalizedCron] });
});

test("Worker Cron accepts an explicit empty replacement confirmed by the upstream", async () => {
  for (const putResult of [{ schedules: [] }, []]) {
    const { service, requests } = fixture({ putResult });
    const result = await service.updateSchedules(accountId, workerName, { schedules: [] });
    assert.deepEqual(requests.find(({ method }) => method === "PUT").body, []);
    assert.deepEqual(result.schedules, []);
  }
});

test("Worker Cron invalid write confirmations do not fall back to the submitted input", async () => {
  for (const putResult of malformedResults) {
    const { service, requests } = fixture({ putResult });
    await assert.rejects(service.updateSchedules(accountId, workerName, { schedules: ["*/5 * * * *"] }), (error) => error.statusCode === 502, JSON.stringify(putResult));
    assert.equal(requests.filter(({ method }) => method === "PUT").length, 1);
  }
  const { service } = fixture({ putStatus: 503 });
  await assert.rejects(service.updateSchedules(accountId, workerName, { schedules: [] }), (error) => error.statusCode === 503);
});

test("Worker Cron rejects missing or malformed replacement inputs before upstream writes", async () => {
  const inputs = [{}, { schedules: null }, { schedules: "*/5 * * * *" }, { schedules: {} }, { schedules: [null] }, { schedules: [1] }, { schedules: [[]] }, { schedules: [{}] }, { schedules: [{ cron: null }] }, { schedules: [{ cron: {} }] }];
  for (const input of inputs) {
    const { service, requests } = fixture();
    await assert.rejects(service.updateSchedules(accountId, workerName, input), (error) => error.statusCode === 400, JSON.stringify(input));
    assert.equal(requests.some(({ method }) => method !== "GET"), false);
  }
});

test("Worker Cron retains string, object and single-cron input compatibility", async () => {
  for (const input of [{ schedules: ["*/5 * * * *"] }, { schedules: [{ cron: "*/5 * * * *" }] }, { cron: "*/5 * * * *" }]) {
    const { service, requests } = fixture();
    await service.updateSchedules(accountId, workerName, input);
    assert.deepEqual(requests.find(({ method }) => method === "PUT").body, [{ cron: "*/5 * * * *" }]);
  }
});
