import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { SpeedDeployService } from "../src/services/cloudflare/speed-deploy-service.js";

const zoneId = "a".repeat(32);
const input = { zoneName: "example.com", accessDomain: "cdn.example.com", targetDomain: "source.example.net",
  fallbackOrigin: "fallback.example.com", optimizedDomain: "preferred.example.net", cacheTtl: "0" };
const record = { id: "b".repeat(32), type: "CNAME", name: input.accessDomain, content: "previous.example.net",
  ttl: 300, proxied: true, comment: "previous record", tags: ["team:website"] };

function fixture({ failAt = "", failAfterAt = "", accessRecord = record, failRollback = false } = {}) {
  const stored = { ssl: "full", fallback: "previous-fallback.example.com", records: new Map() };
  if (accessRecord) stored.records.set(accessRecord.id, structuredClone(accessRecord));
  stored.records.set("fallback", { id: "c".repeat(32), type: "A", name: input.fallbackOrigin, proxied: true, content: "127.0.0.1" });
  const writes = [];
  let failed = false;
  const beforeWrite = (kind, body) => {
    writes.push({ kind, body });
    if (kind === failAt && !failed) { failed = true; throw new HttpError(503, "upstream write failed"); }
    if (failed && failRollback) throw new HttpError(403, "restore denied");
  };
  const afterWrite = (kind) => {
    if (kind === failAfterAt && !failed) { failed = true; throw new HttpError(504, "confirmation timed out"); }
  };
  const service = new SpeedDeployService({ cloudflareClient: {
    async get(path) {
      if (path.endsWith("/settings/ssl")) return { result: { id: "ssl", value: stored.ssl, editable: true } };
      if (path.endsWith("/fallback_origin")) return { result: { origin: stored.fallback, status: "active" } };
      if (path.endsWith("/custom_hostnames")) return { result: [] };
      return { result: { name: input.zoneName } };
    },
    async patch(path, body) {
      beforeWrite("ssl", body); stored.ssl = body.value;
      afterWrite("ssl");
      return { result: { id: "ssl", value: stored.ssl, editable: true } };
    },
    async put(path, body) {
      beforeWrite("fallback", body); stored.fallback = body.origin;
      afterWrite("fallback");
      return { result: { origin: stored.fallback, status: "active" } };
    },
    async post(path, body) {
      beforeWrite("hostname", body);
      return { result: { id: "hostname-1", ...body } };
    },
  }, dnsRecordsService: {
    async listRecords() { return [...stored.records.values()].map((item) => structuredClone(item)); },
    async updateRecord(zone, id, body) {
      beforeWrite("dns", body); const next = { id, ...body }; stored.records.set(id, next); afterWrite("dns"); return next;
    },
    async createRecord(zone, body) {
      beforeWrite("dns", body); const next = { id: "new-dns", ...body }; stored.records.set(next.id, next); return next;
    },
    async deleteRecord(zone, id) { beforeWrite("dns-delete", { id }); stored.records.delete(id); return { id }; },
  } });
  return { service, writes, stored };
}

test("speed deploy refuses non-CNAME access records before any configuration write", async () => {
  for (const type of ["A", "AAAA", "TXT", "MX"]) {
    const api = fixture({ accessRecord: { ...record, type } });
    await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 409 });
    assert.deepEqual(api.writes, []);
  }
});

test("a failed speed deploy restores existing DNS, SSL and fallback state", async () => {
  for (const failAt of ["ssl", "fallback", "hostname"]) {
    const api = fixture({ failAt });
    await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 503 });
    assert.deepEqual(api.stored.records.get(record.id), record);
    assert.equal(api.stored.ssl, "full");
    assert.equal(api.stored.fallback, "previous-fallback.example.com");
  }
});

test("a failed speed deploy removes only its newly created DNS record", async () => {
  const api = fixture({ failAt: "hostname", accessRecord: null });
  await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 503 });
  assert.equal(api.stored.records.has("new-dns"), false);
  assert.equal(api.stored.records.has("fallback"), true);
});

test("ambiguous write confirmations still restore known DNS and Zone settings", async () => {
  for (const failAfterAt of ["dns", "ssl", "fallback"]) {
    const api = fixture({ failAfterAt });
    await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 504 });
    assert.deepEqual(api.stored.records.get(record.id), record);
    assert.equal(api.stored.ssl, "full");
    assert.equal(api.stored.fallback, "previous-fallback.example.com");
  }
});

test("failed speed compensation reports the unresolved configuration and cleanup error", async () => {
  const api = fixture({ failAt: "hostname", failRollback: true });
  await assert.rejects(api.service.deploy(zoneId, input), (error) => {
    assert.equal(error.statusCode, 503);
    assert.match(error.message, /upstream write failed/);
    assert.match(error.message, /restore denied/);
    assert.match(error.message, /DNS|SSL|回退源/);
    return true;
  });
});

test("unsupported speed cache TTL is rejected rather than reported as applied", async () => {
  const api = fixture();
  await assert.rejects(api.service.deploy(zoneId, { ...input, cacheTtl: "120" }), { statusCode: 400 });
  assert.deepEqual(api.writes, []);
});

test("malformed custom hostnames return 502 instead of breaking inventory rendering", async () => {
  for (const item of [null, {}, [], "broken"]) {
    const service = new SpeedDeployService({ cloudflareClient: { async get(path) {
      if (path.endsWith("/custom_hostnames")) return { result: [item] };
      if (path.endsWith("/fallback_origin")) return { result: { origin: input.fallbackOrigin } };
      return { result: { name: input.zoneName } };
    } }, dnsRecordsService: { async listRecords() { return []; } } });
    await assert.rejects(service.listCustomHostnames(zoneId), { statusCode: 502 });
    const state = await service.listManagedDomains(zoneId);
    assert.deepEqual(state.domains, []);
  }
});

test("speed deploy serializes Zone writes through compensation before starting the next domain", async () => {
  const api = fixture({ failAt: "hostname" });
  let release;
  let entered;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  const patch = api.service.cloudflareClient.patch;
  let sslWrites = 0;
  api.service.cloudflareClient.patch = async (...args) => {
    if (++sslWrites === 1) { entered(); await gate; }
    return patch(...args);
  };
  const first = api.service.deploy(zoneId, input).then(() => null, (error) => error);
  await started;
  const second = api.service.deploy(zoneId.toUpperCase(), { ...input, accessDomain: "next.example.com" });
  await new Promise((resolve) => setImmediate(resolve));
  const writesBeforeRelease = api.writes.length;
  release();
  const [failure, success] = await Promise.all([first, second]);
  assert.equal(writesBeforeRelease, 1);
  assert.equal(failure.statusCode, 503);
  assert.equal(success.accessDomain, "next.example.com");
  assert.deepEqual(api.stored.records.get(record.id), record);
  assert.equal(api.stored.ssl, "strict");
  assert.equal(api.service.zoneMutationLocks.size, 0);
});
