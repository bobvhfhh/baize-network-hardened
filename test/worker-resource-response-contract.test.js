import assert from "node:assert/strict";
import test from "node:test";

import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountId = "a".repeat(32);
const zoneId = "b".repeat(32);
const malformed = [null, {}, [], "broken", { id: 123, name: 123 }];
const operations = [
  ["accounts", (api) => api.listAccounts()],
  ["scripts", (api) => api.listWorkers(accountId)],
  ["routes", (api) => api.listRoutes(zoneId)],
  ["domains", (api) => api.listDomains(accountId)],
  ["deployments", (api) => api.listDeployments(accountId, "demo")],
  ["queues", (api) => api.listQueues(accountId)],
  ["secrets", (api) => api.listSecrets(accountId, "demo")],
];
for (const [name, operation] of operations) {
  test("Worker " + name + " malformed entries return 502", async () => {
    for (const item of malformed) {
      const api = new WorkersService({ cloudflareClient: { async get(path) {
        return { result: name !== "accounts" && path === "accounts" ? [{ id: accountId }] : [item] };
      } } });
      await assert.rejects(operation(api), { statusCode: 502 });
    }
  });
}

test("Worker settings never pass malformed bindings to the frontend", async () => {
  for (const result of [null, [], "broken", { bindings: [null] }, { bindings: {} }]) {
    const api = new WorkersService({ cloudflareClient: { async get() { return { result }; } } });
    await assert.rejects(api.getSettings(accountId, "demo"), { statusCode: 502 });
  }
  const api = new WorkersService({ cloudflareClient: { async get() { return { result: { bindings: [] } }; } } });
  assert.deepEqual((await api.getSettings(accountId, "demo")).bindings, []);
});

test("Worker Tail requires usable upstream session information", async () => {
  const account = { id: accountId, name: "Test Account", type: "standard" };

  for (const result of [undefined, null, [], {}, { id: "" }, { url: "  " }, { id: 12, url: null }]) {
    const api = new WorkersService({ cloudflareClient: {
      async get() { return { result: [account] }; },
      async post() { return { ...(result === undefined ? {} : { result }) }; },
    } });
    await assert.rejects(api.createTail(accountId, "demo"), { statusCode: 502 });
  }

  const tail = { id: "tail-1", url: "wss://tail.example.invalid/session" };
  const api = new WorkersService({ cloudflareClient: {
    async get() { return { result: [account] }; },
    async post() { return { result: tail }; },
  } });
  assert.deepEqual((await api.createTail(accountId, "demo")).tail, tail);
});

test("Worker route and domain creation require an upstream resource confirmation", async () => {
  for (const result of malformed) {
    const api = new WorkersService({ cloudflareClient: {
      async get() { return { result: [{ id: accountId }] }; },
      async post() { return { result }; },
      async put() { return { result }; },
    } });
    await assert.rejects(api.createRoute(zoneId, { scriptName: "demo", zoneName: "example.com", pattern: "cdn.example.com/*" }), { statusCode: 502 });
    await assert.rejects(api.createDomain(accountId, { zoneId, zoneName: "example.com", scriptName: "demo", hostname: "cdn.example.com" }), { statusCode: 502 });
  }
});
