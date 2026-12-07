import assert from "node:assert/strict";
import test from "node:test";

import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

const accountId = "a".repeat(32);
const resources = [
  { type: "pages", id: "demo-site", item: { id: "project-id", name: "demo-site" } },
  { type: "d1", id: "database-id", item: { uuid: "database-id", name: "demo-db" } },
  { type: "r2", id: "demo-bucket", item: { name: "demo-bucket" } },
  { type: "kv", id: "namespace-id", item: { id: "namespace-id", title: "APP_CACHE" } },
  { type: "tunnels", id: "tunnel-id", item: { id: "tunnel-id", name: "demo-tunnel", config_src: "local" } },
];
const malformedItems = [null, {}, [], "broken", { id: 123, name: 123, uuid: 123 }];

function fixture(result) {
  return new DeveloperResourcesService({ cloudflareClient: {
    async get(path) { return { result: path === "accounts" ? [{ id: accountId }] : result }; },
    async post() { return { result }; },
  } });
}

for (const { type, id, item } of resources) {
  test(type + " lists reject malformed entries instead of crashing or returning empty identifiers", async () => {
    for (const malformed of malformedItems) {
      await assert.rejects(fixture([malformed]).list(type, accountId), { statusCode: 502 });
    }
    const result = await fixture([item]).list(type, accountId);
    assert.equal(result.items[0].id, id);
    assert.deepEqual((await fixture([]).list(type, accountId)).items, []);
  });

  test(type + " creation requires a confirmed resource instead of fabricating input data", async () => {
    for (const malformed of malformedItems) {
      await assert.rejects(fixture(malformed).create(type, accountId, { name: id }), { statusCode: 502 });
    }
    assert.equal((await fixture(item).create(type, accountId, { name: id })).item.id, id);
    if (type === "r2") {
      assert.equal((await fixture({ bucket: item }).create(type, accountId, { name: id })).item.id, id);
    }
  });
}
