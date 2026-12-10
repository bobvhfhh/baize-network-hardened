import assert from "node:assert/strict";
import test from "node:test";

import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

const accountId = "a".repeat(32);
const namespaceId = "namespace-1";
const client = (result) => ({ async get(path) { return { result: path === "accounts" ? [{ id: accountId }] : result }; } });

test("invalid resource URL encoding returns 400 before a delete or detail read", async () => {
  for (const method of ["delete", "getDetail"]) {
    const api = new DeveloperResourcesService({ cloudflareClient: client({}) });
    await assert.rejects(api[method]("kv", accountId, "%E0%A4"), { statusCode: 400 });
  }
});

test("missing KV and Tunnel details are upstream errors instead of synthesized resources", async () => {
  const api = new DeveloperResourcesService({ cloudflareClient: client(null) });
  await assert.rejects(api.getKvNamespace(accountId, namespaceId), { statusCode: 502 });
  await assert.rejects(api.getTunnel(accountId, "tunnel-1"), { statusCode: 502 });
});

test("missing or malformed D1 query results cannot be reported as a successful empty query", async () => {
  for (const result of [null, {}, [], [null], [{ success: true }], [{ success: true, results: [null] }], [{ success: false, results: [] }]]) {
    const api = new DeveloperResourcesService({ cloudflareClient: {
      ...client({}), async post() { return { result }; },
    } });
    await assert.rejects(api.queryD1(accountId, "database-1", { sql: "SELECT 1" }), { statusCode: 502 });
  }
  const api = new DeveloperResourcesService({ cloudflareClient: {
    ...client({}), async post() { return { result: [{ success: true, results: [], meta: {} }] }; },
  } });
  assert.deepEqual((await api.queryD1(accountId, "database-1", { sql: "SELECT 1" })).results[0].results, []);
});

test("developer accounts and KV key entries validate their identifiers", async () => {
  for (const item of [null, {}, [], "broken", { id: 123, name: 123 }]) {
    const api = new DeveloperResourcesService({ cloudflareClient: { async get() { return { result: [item] }; } } });
    await assert.rejects(api.listAccounts(), { statusCode: 502 });
    await assert.rejects(api.listKvKeysPage(accountId, namespaceId), { statusCode: 502 });
  }
});

test("Pages creation rejects unsupported name characters before Cloudflare writes", async () => {
  const writes = [];
  const api = new DeveloperResourcesService({ cloudflareClient: {
    ...client({}), async post(path, body) { writes.push(body); return { result: body }; },
  } });
  for (const name of ["Demo.Site", "demo_site", "demo.site", "-demo"]) {
    await assert.rejects(api.create("pages", accountId, { name }), { statusCode: 400 });
  }
  assert.deepEqual(writes, []);
  assert.equal((await api.create("pages", accountId, { name: "demo-site" })).item.id, "demo-site");
});

test("R2 object listing follows cursor pages and retains all objects", async () => {
  const requests = [];
  const api = new DeveloperResourcesService({ cloudflareClient: {
    async get(path, query) {
      requests.push(query);
      return { result: { objects: [{ key: requests.length === 1 ? "first.txt" : "second.txt" }] },
        result_info: { cursor: requests.length === 1 ? "next-page" : "" } };
    },
  } });
  const result = await api.listR2Objects(accountId, "demo-bucket");
  assert.deepEqual(result.map(({ key }) => key), ["first.txt", "second.txt"]);
  assert.equal(requests[1].cursor, "next-page");
});

test("KV key listing preserves valid whitespace keys exactly", async () => {
  const api = new DeveloperResourcesService({ cloudflareClient: client([{ name: "   " }, { name: " padded " }]) });
  assert.deepEqual((await api.listKvKeysPage(accountId, namespaceId)).keys.map(({ name }) => name), ["   ", " padded "]);
});

test("R2 lists reject malformed object entries and preserve whitespace keys", async () => {
  for (const item of [null, {}, [], "broken", { key: 123 }]) {
    const api = new DeveloperResourcesService({ cloudflareClient: client({ objects: [item] }) });
    await assert.rejects(api.listR2Objects(accountId, "demo-bucket"), { statusCode: 502 });
  }
  const api = new DeveloperResourcesService({ cloudflareClient: client({ objects: [{ key: "  " }] }) });
  assert.equal((await api.listR2Objects(accountId, "demo-bucket"))[0].key, "  ");
});

test("Tunnel connections reject null entries as a business error", async () => {
  const api = new DeveloperResourcesService({
    cloudflareClient: client({ id: "tunnel-1", connections: [null] }),
  });

  await assert.rejects(api.getTunnel(accountId, "tunnel-1"), (error) => {
    assert.equal(error.statusCode, 502);
    assert.doesNotMatch(error.message, /Cannot read properties/);
    return true;
  });
});

test("Pages deployment and domain lists reject malformed result arrays", async () => {
  for (const result of [null, [null], [{}]]) {
    const api = new DeveloperResourcesService({
      cloudflareClient: { async get() { return { result }; } },
    });

    await assert.rejects(api.listPagesDeployments(accountId, "demo-pages"), { statusCode: 502 });
    await assert.rejects(api.listPagesDomains(accountId, "demo-pages"), { statusCode: 502 });
  }
});

test("Developer account pagination stops at the bounded page limit", async () => {
  let requests = 0;
  const api = new DeveloperResourcesService({
    cloudflareClient: {
      async get() {
        requests += 1;
        assert.ok(requests <= 1000, "pagination must stop before page 1001");
        return { result: [], result_info: { total_pages: requests + 1 } };
      },
    },
  });

  await assert.rejects(api.listAccounts(), { statusCode: 502 });
  assert.equal(requests, 1000);
});
