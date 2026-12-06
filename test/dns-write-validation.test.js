import assert from "node:assert/strict";
import { test } from "node:test";

import { parseDnsBulkText } from "../public/js/actions/dns-actions.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";

const zoneId = "a".repeat(32);

function createService() {
  const writes = [];
  const service = new DnsRecordsService({
    cloudflareClient: {
      async post(path, body) {
        writes.push({ path, body });
        return { result: { id: String(writes.length).padStart(32, "0"), ...body } };
      },
    },
  });

  return { service, writes };
}

test("MX bulk shorthand preserves priorities zero and one through Cloudflare writes", async () => {
  const { service, writes } = createService();
  const inputs = parseDnsBulkText([
    "MX @ zero.example.com 300 0",
    "MX @ one.example.com 300 1",
    "MX @ explicit.example.com 300 false 1",
    "A @ 192.0.2.1 300 1",
  ].join("\n"));

  const results = await service.createRecords(zoneId, inputs);

  assert.deepEqual(writes.slice(0, 3).map(({ body }) => body.priority), [0, 1, 1]);
  assert.deepEqual(results.slice(0, 3).map((record) => record.priority), [0, 1, 1]);
  assert.equal(writes[3].body.proxied, true);
});

test("DNS bulk validates every record before making the first Cloudflare write", async () => {
  const { service, writes } = createService();

  await assert.rejects(service.createRecords(zoneId, [
    { type: "A", name: "valid.example.com", content: "192.0.2.1" },
    { type: "MX", name: "invalid.example.com", content: "mail.example.com", priority: 65536 },
  ]), (error) => error.statusCode === 400);

  assert.deepEqual(writes, []);

  const records = await service.createRecords(zoneId, [
    { type: "a", name: " valid.example.com ", content: "192.0.2.1", ttl: 300, proxied: true },
    { type: "mx", name: "mail.example.com", content: "mail.example.com", priority: 1 },
  ]);

  assert.equal(records.length, 2);
  assert.deepEqual(writes.map(({ body }) => [body.type, body.name]), [
    ["A", "valid.example.com"],
    ["MX", "mail.example.com"],
  ]);
});
