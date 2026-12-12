import assert from "node:assert/strict";
import test from "node:test";
import { SaasService } from "../src/services/cloudflare/saas-service.js";
import { HttpError } from "../src/lib/http-error.js";
import { ZoneSettingsMutationQueue } from "../src/services/cloudflare/zone-settings-mutation-queue.js";

const zoneId = "a".repeat(32);
const fallback = { origin: "origin.saas.test", status: "active" };
const record = { id: "b".repeat(32), type: "A", name: fallback.origin, content: "192.0.2.10", proxied: true };
function setup({ records = [record], hosts = [], fallbackError = null } = {}) {
  const writes = [];
  const client = {
    async get(path, query) {
      if (path === `zones/${zoneId}`) return { result: { id: zoneId, name: "saas.test", status: "active" } };
      if (path.endsWith("fallback_origin")) { if (fallbackError) throw fallbackError; return { result: fallback }; }
      if (path.endsWith("custom_hostnames")) return { result: query?.page === 2 ? [] : hosts, result_info: { total_pages: 1 } };
      const found = hosts.find((host) => path.endsWith(`/${host.id}`));
      if (found) return { result: found };
      throw new Error(`Unexpected read: ${path}`);
    },
    async put(path, body) { writes.push({ method: "PUT", path, body }); return { result: { ...body, status: "pending" } }; },
    async post(path, body) { writes.push({ method: "POST", path, body }); return { result: { ...body, id: "new-host", status: "pending", ssl: { ...body.ssl, status: "pending_validation" } } }; },
    async delete(path) { writes.push({ method: "DELETE", path }); return { result: { id: path.split("/").at(-1) } }; },
  };
  const dns = { async listRecords() { return records; }, async createRecord(id, input) { writes.push({ method: "DNS", id, body: input }); return { id: "c".repeat(32), ...input }; } };
  return { service: new SaasService({ cloudflareClient: client, dnsRecordsService: dns, zoneSettingsMutationQueue: new ZoneSettingsMutationQueue() }), writes, client };
}

test("SaaS overview exposes real hostname, SSL and ownership validation separately", async () => {
  const host = { id: "host-1", hostname: "customer.test", status: "pending", ownership_verification: { type: "txt", name: "_cf-custom-hostname.customer.test", value: "ownership-token" }, ownership_verification_http: { http_url: "http://customer.test/token", http_body: "body" }, ssl: { status: "pending_validation", method: "txt", validation_records: [{ txt_name: "_acme-challenge.customer.test", txt_value: "certificate-token" }], validation_errors: [{ message: "not yet found" }] } };
  const { service } = setup({ hosts: [host] });
  const overview = await service.getOverview(zoneId);
  assert.equal(overview.zone.name, "saas.test");
  assert.equal(overview.hostnames[0].ownershipVerification.value, "ownership-token");
  assert.equal(overview.hostnames[0].ssl.validationRecords[0].txt_value, "certificate-token");
  assert.equal(overview.hostnames[0].ownershipVerificationHttp.http_body, "body");
  assert.equal(overview.hostnames[0].ssl.status, "pending_validation");
});

test("fallback origin must be a proxied record in the requested zone before any write", async () => {
  for (const records of [[], [{ ...record, proxied: false }], [{ ...record, type: "TXT" }]]) {
    const { service, writes } = setup({ records });
    await assert.rejects(() => service.setFallbackOrigin(zoneId, { origin: fallback.origin }), (e) => e.statusCode === 400);
    assert.equal(writes.length, 0);
  }
  const { service, writes } = setup();
  await assert.rejects(() => service.setFallbackOrigin(zoneId, { origin: "external.test" }), (e) => e.statusCode === 400);
  await service.setFallbackOrigin(zoneId, { origin: fallback.origin });
  assert.deepEqual(writes[0], { method: "PUT", path: `zones/${zoneId}/custom_hostnames/fallback_origin`, body: { origin: fallback.origin } });
});

test("SaaS CNAME creation stops on conflicts and creates only a proxied record to the fallback", async () => {
  const { service, writes } = setup({ records: [record, { name: "edge.saas.test", type: "CNAME", content: "other.test", proxied: false }] });
  await assert.rejects(() => service.createCnameTarget(zoneId, { hostname: "edge.saas.test" }), (e) => e.statusCode === 409);
  assert.equal(writes.length, 0);
  const fresh = setup();
  await fresh.service.createCnameTarget(zoneId, { hostname: "edge.saas.test" });
  assert.equal(fresh.writes[0].body.content, "origin.saas.test");
  assert.equal(fresh.writes[0].body.proxied, true);
  assert.equal(fresh.writes[0].body.type, "CNAME");
});

test("custom hostname creation sends supported DV validation and forbids the zone apex", async () => {
  const { service, writes } = setup();
  await assert.rejects(() => service.createHostname(zoneId, { hostname: "saas.test", method: "http" }), (e) => e.statusCode === 400);
  await assert.rejects(() => service.createHostname(zoneId, { hostname: "customer.test", method: "email" }), (e) => e.statusCode === 400);
  await service.createHostname(zoneId, { hostname: "customer.test", method: "txt" });
  assert.deepEqual(writes[0].body, { hostname: "customer.test", ssl: { method: "txt", type: "dv" } });
});

test("SaaS deletion validates the hostname identity and never deletes DNS", async () => {
  const { service, writes } = setup({ hosts: [{ id: "host-1", hostname: "customer.test", ssl: {} }] });
  await service.deleteHostname(zoneId, "host-1");
  assert.deepEqual(writes, [{ method: "DELETE", path: `zones/${zoneId}/custom_hostnames/host-1` }]);
});

test("SaaS overview treats only missing fallback as unconfigured and rejects malformed lists", async () => {
  const missing = setup({ fallbackError: new HttpError(404, "missing") });
  assert.equal((await missing.service.getOverview(zoneId)).fallback.origin, "");
  const denied = setup({ fallbackError: new HttpError(403, "denied") });
  await assert.rejects(() => denied.service.getOverview(zoneId), (e) => e.statusCode === 403);
  const invalid = setup();
  invalid.client.get = async () => ({ result: null });
  await assert.rejects(() => invalid.service.getOverview(zoneId), (e) => e.statusCode === 502);
});

test("empty SaaS pagination accepts zero pages and total-count pagination reads remaining hosts", async () => {
  const { service, client } = setup();
  const original = client.get.bind(client);
  client.get = async (path, query) => path.endsWith("custom_hostnames") ? { result: [], result_info: { total_pages: 0, total_count: 0 } } : original(path, query);
  assert.deepEqual((await service.getOverview(zoneId)).hostnames, []);
  const pages = [];
  client.get = async (path, query) => {
    if (!path.endsWith("custom_hostnames")) return original(path, query);
    pages.push(query.page);
    return { result: [{ id: `host-${query.page}`, hostname: `customer-${query.page}.test`, ssl: {} }], result_info: { total_count: 51 } };
  };
  assert.equal((await service.getOverview(zoneId)).hostnames.length, 2);
  assert.deepEqual(pages, [1, 2]);
});

test("SaaS hostname pagination keeps reading full pages when Cloudflare omits result metadata", async () => {
  const { service, client } = setup();
  const original = client.get.bind(client), pages = [];
  client.get = async (path, query) => {
    if (!path.endsWith("custom_hostnames")) return original(path, query);
    pages.push(query.page);
    const count = query.page === 1 ? 50 : 1;
    return { result: Array.from({ length: count }, (_, index) => ({
      id: `page-${query.page}-${index}`, hostname: `customer-${query.page}-${index}.test`, ssl: {},
    })) };
  };
  const hosts = await service.getOverview(zoneId);
  assert.equal(hosts.hostnames.length, 51);
  assert.deepEqual(pages, [1, 2]);
});

test("SaaS duplicate hostname identities stop loading rather than exposing ambiguous delete targets", async () => {
  const { service } = setup({ hosts: [{ id: "same", hostname: "first.test" }, { id: "same", hostname: "second.test" }] });
  await assert.rejects(() => service.getOverview(zoneId), (e) => e.statusCode === 502);
});
