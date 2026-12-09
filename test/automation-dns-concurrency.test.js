import assert from "node:assert/strict";
import test from "node:test";

import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { automationSettingsById } from "../src/services/cloudflare/automation-definitions.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";

const zoneId = "a".repeat(32);
const otherZoneId = "b".repeat(32);
const recordId = "c".repeat(32);
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function fixture({ proxied = false, firstConfirmation = "valid", recordCount = 1 } = {}) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const zones = new Map();
  const writes = [];
  const recordsFor = (zone) => {
    const key = zone.toLowerCase();
    if (!zones.has(key)) zones.set(key, Array.from({ length: recordCount }, (_, index) => ({
      id: index === 0 ? recordId : "d".repeat(32), type: "A", name: `${index}.example.com`,
      content: "127.0.0.1", ttl: 300, proxied, proxiable: true, comment: "original note",
      tags: ["owner:operator"], settings: { ipv4_only: true },
    })));
    return zones.get(key);
  };
  const ok = (result) => Response.json({ success: true, result, result_info: { total_pages: 1 } });
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-dns-concurrency-token",
    async fetchImpl(url, options) {
      const [, , zone, ...segments] = url.pathname.split("/");
      const endpoint = segments.join("/");
      if (options.method === "GET") {
        if (!endpoint) return ok({ id: zone, name: "example.com" });
        if (endpoint === "dns_records") return ok(structuredClone(recordsFor(zone)));
        if (["firewall/rules", "pagerules"].includes(endpoint)) return ok([]);
        if (endpoint === "cache/tiered_cache_smart_topology_enable") return ok({ value: "off" });
        const definition = automationSettingsById.get(segments[1]);
        assert.ok(definition, `Unexpected read: ${endpoint}`);
        return ok({ id: definition.id, value: definition.toApi ? definition.toApi(definition.fallback) : definition.fallback });
      }
      assert.equal(options.method, "PATCH");
      assert.equal(segments[0], "dns_records");
      const body = JSON.parse(options.body);
      writes.push({ zone: zone.toLowerCase(), body });
      const firstWrite = writes.length === 1;
      if (firstWrite) {
        entered.resolve();
        await release.promise;
        if (firstConfirmation === "rejected") {
          return Response.json({ success: false, errors: [{ message: "write denied" }] }, { status: 403 });
        }
      }
      const record = recordsFor(zone).find((item) => item.id === segments[1]);
      assert.ok(record, `Unknown record: ${endpoint}`);
      Object.assign(record, body);
      record.proxiable = ["A", "AAAA", "CNAME"].includes(record.type);
      return ok(firstWrite && firstConfirmation === "missing" ? undefined : structuredClone(record));
    },
  });
  const dns = new DnsRecordsService({ cloudflareClient: client });
  return {
    service: new AutomationService({ cloudflareClient: client, dnsRecordsService: dns }),
    dns,
    entered: entered.promise, release: release.resolve, recordsFor, writes,
  };
}

for (const initial of [false, true]) {
  test(`DNS proxy ${initial ? "enable waits for disable" : "disable waits for enable"} and becomes the final state`, async () => {
    const api = fixture({ proxied: initial, recordCount: 2 });
    const first = api.service.updateDnsProxy(zoneId, { enabled: !initial });
    await api.entered;
    let finished = false;
    const second = api.service.updateDnsProxy(zoneId.toUpperCase(), { enabled: initial }).then((result) => {
      finished = true;
      return result;
    });
    await nextTurn();
    const finishedBeforeRelease = finished;
    api.release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(finishedBeforeRelease, false, "the later request waits for the entire earlier batch");
    assert.equal(firstResult.dnsProxy.enabled, !initial);
    assert.equal(secondResult.dnsProxy.enabled, initial);
    assert.deepEqual(api.recordsFor(zoneId).map((item) => item.proxied), [initial, initial]);
    assert.equal(secondResult.applied[0].count, 2);
  });
}

test("concurrent duplicate DNS proxy enables count only the records each request changed", async () => {
  const api = fixture();
  const first = api.service.updateDnsProxy(zoneId, { enabled: true });
  await api.entered;
  const second = api.service.updateDnsProxy(zoneId, { enabled: true });
  await nextTurn();
  api.release();
  const results = await Promise.all([first, second]);
  assert.equal(api.writes.length, 1);
  assert.deepEqual(results.map((result) => result.applied[0].count), [1, 0]);
  assert.equal(api.recordsFor(zoneId)[0].proxied, true);
});

test("a queued DNS proxy disable rereads an earlier write whose confirmation was lost", async () => {
  const api = fixture({ firstConfirmation: "missing" });
  const first = assert.rejects(api.service.updateDnsProxy(zoneId, { enabled: true }), { statusCode: 502 });
  await api.entered;
  const second = api.service.updateDnsProxy(zoneId, { enabled: false });
  await nextTurn();
  api.release();
  const [, result] = await Promise.all([first, second]);
  assert.equal(result.dnsProxy.enabled, false);
  assert.equal(api.recordsFor(zoneId)[0].proxied, false);
  assert.equal(result.applied[0].count, 1);
});

test("an upstream DNS proxy failure releases the queue for a later enable", async () => {
  const api = fixture({ firstConfirmation: "rejected" });
  const first = assert.rejects(api.service.updateDnsProxy(zoneId, { enabled: true }), { statusCode: 502 });
  await api.entered;
  const second = api.service.updateDnsProxy(zoneId, { enabled: true });
  await nextTurn();
  api.release();
  const [, result] = await Promise.all([first, second]);
  assert.equal(result.dnsProxy.enabled, true);
  assert.equal(api.recordsFor(zoneId)[0].proxied, true);
  assert.equal(result.applied[0].count, 1);
});

test("DNS proxy writes in another Zone complete while the first Zone is pending", async () => {
  const api = fixture();
  const first = api.service.updateDnsProxy(zoneId, { enabled: true });
  await api.entered;
  let finished = false;
  const second = api.service.updateDnsProxy(otherZoneId, { enabled: true }).then((result) => {
    finished = true;
    return result;
  });
  await nextTurn();
  const finishedBeforeRelease = finished;
  api.release();
  await Promise.all([first, second]);
  assert.equal(finishedBeforeRelease, true);
  assert.equal(api.recordsFor(zoneId)[0].proxied, true);
  assert.equal(api.recordsFor(otherZoneId)[0].proxied, true);
});

test("DNS edits wait for an earlier proxy mutation and retain their saved fields", async () => {
  const api = fixture();
  const first = api.service.updateDnsProxy(zoneId, { enabled: true });
  await api.entered;
  let editFinished = false;
  const edit = api.dns.updateRecord(zoneId, recordId, {
    type: "CNAME", name: "renamed.example.com", content: "new-origin.example.com", ttl: 600, comment: "updated note",
  }).then((result) => {
    editFinished = true;
    return result;
  });
  await nextTurn();
  const finishedBeforeRelease = editFinished;
  api.release();
  const [result, edited] = await Promise.all([first, edit]);
  assert.equal(finishedBeforeRelease, false, "a normal DNS edit waits for the proxy mutation on the same record");
  assert.equal(edited.content, "new-origin.example.com");
  const [stored] = api.recordsFor(zoneId);
  assert.equal(result.dnsProxy.enabled, true);
  assert.equal(stored.type, "CNAME");
  assert.equal(stored.name, "renamed.example.com");
  assert.equal(stored.content, "new-origin.example.com");
  assert.equal(stored.ttl, 600);
  assert.equal(stored.comment, "updated note");
  assert.deepEqual(stored.tags, ["owner:operator"]);
  assert.deepEqual(stored.settings, { ipv4_only: true });
});

test("DNS proxy rereads a record after a preceding DNS edit releases the shared lock", async () => {
  const api = fixture();
  const edit = api.dns.updateRecord(zoneId, recordId, {
    type: "CNAME", name: "edited.example.com", content: "origin.example.com", ttl: 600, comment: "edited note",
  });
  await api.entered;
  const proxy = api.service.updateDnsProxy(zoneId, { enabled: true });
  await nextTurn();
  const writesBeforeRelease = api.writes.length;
  api.release();
  const [edited, result] = await Promise.all([edit, proxy]);
  assert.equal(writesBeforeRelease, 1, "the proxy waits for the preceding DNS edit");
  assert.equal(edited.name, "edited.example.com");
  const [stored] = api.recordsFor(zoneId);
  assert.equal(result.dnsProxy.enabled, true);
  assert.equal(stored.type, "CNAME");
  assert.equal(stored.name, "edited.example.com");
  assert.equal(stored.content, "origin.example.com");
  assert.equal(stored.ttl, 600);
  assert.equal(stored.comment, "edited note");
  assert.equal(stored.proxied, true);
});

test("DNS proxy does not count a record already enabled by a preceding normal edit", async () => {
  const api = fixture();
  const edit = api.dns.updateRecord(zoneId, recordId, {
    type: "A", name: "edited.example.com", content: "127.0.0.2", ttl: 600, proxied: true,
  });
  await api.entered;
  const proxy = api.service.updateDnsProxy(zoneId, { enabled: true });
  await nextTurn();
  api.release();
  const [, result] = await Promise.all([edit, proxy]);
  assert.equal(api.writes.length, 1);
  assert.equal(result.applied[0].count, 0);
  assert.equal(result.dnsProxy.enabled, true);
});

test("DNS proxy stops when a preceding normal edit changes the record to an unsupported type", async () => {
  const api = fixture();
  const edit = api.dns.updateRecord(zoneId, recordId, {
    type: "TXT", name: "edited.example.com", content: "retained-text", ttl: 600,
  });
  await api.entered;
  const proxy = api.service.updateDnsProxy(zoneId, { enabled: true }).then(
    (result) => ({ result }), (error) => ({ error })
  );
  await nextTurn();
  api.release();
  const [, outcome] = await Promise.all([edit, proxy]);
  assert.equal(outcome.error?.statusCode, 502);
  assert.equal(api.writes.length, 1, "unsupported records must not receive a proxy PATCH");
  assert.equal(api.recordsFor(zoneId)[0].type, "TXT");
  assert.equal(api.recordsFor(zoneId)[0].content, "retained-text");
});
