import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";

const zoneId = "a".repeat(32);
const recordId = "b".repeat(32);
const original = {
  id: recordId,
  type: "CNAME",
  name: "cdn.example.com",
  content: "old.example.net",
  ttl: 300,
  proxied: false,
  proxiable: true,
  comment: "manual",
  tags: [],
};

test("CNAME update with an incomplete response returns the confirmed DNS record", async () => {
  let current = { ...original };
  let reads = 0;
  const service = new DnsRecordsService({ cloudflareClient: {
    async get() {
      reads += 1;
      return { result: [current] };
    },
    async patch(_path, body) {
      current = { ...current, ...body };
      return { result: {} };
    },
  } });

  const record = await service.upsertCnameRecord(zoneId, {
    name: original.name,
    content: "preferred.example.net",
    ttl: 1,
    proxied: false,
    comment: "Worker preferred hostname",
  });

  assert.equal(reads, 3);
  assert.equal(record.id, recordId);
  assert.equal(record.content, "preferred.example.net");
  assert.equal(record.comment, "Worker preferred hostname");
});

test("CNAME creation with an incomplete response returns the confirmed DNS record", async () => {
  let current = null;
  const service = new DnsRecordsService({ cloudflareClient: {
    async get() { return { result: current ? [current] : [] }; },
    async post(_path, body) {
      current = { id: recordId, ...body, proxiable: true, tags: [] };
      return { result: {} };
    },
  } });

  const record = await service.upsertCnameRecord(zoneId, {
    name: "cdn.example.com",
    content: "preferred.example.net",
    ttl: 1,
    proxied: false,
    comment: "Worker preferred hostname",
  });

  assert.equal(record.id, recordId);
  assert.equal(record.content, "preferred.example.net");
});

test("unconfirmed CNAME writes report that Cloudflare may have applied them", async () => {
  let reads = 0;
  const service = new DnsRecordsService({ cloudflareClient: {
    async get() {
      reads += 1;
      if (reads > 2) throw new HttpError(503, "DNS read unavailable");
      return { result: [original] };
    },
    async patch() { return { result: {} }; },
  } });

  await assert.rejects(service.upsertCnameRecord(zoneId, {
    name: original.name,
    content: "preferred.example.net",
    ttl: 1,
    proxied: false,
    comment: "Worker preferred hostname",
  }), (error) => {
    assert.equal(error.statusCode, 502);
    assert.match(error.message, /cdn\.example\.com/);
    assert.match(error.message, /may have been written/i);
    return true;
  });
});
