import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { SqliteStore } from "../src/services/sqlite-store.js";
import { FreeDomainsService } from "../src/services/free-domains-service.js";
import { FreeDomainsController } from "../src/controllers/free-domains-controller.js";

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const domain = { id: 7, full_domain: "demo.example.net", status: "active", expires_at: "2027-12-12" };
const record = { id: 31, name: "demo.example.net", type: "A", content: "127.0.0.1", ttl: 600, priority: null };

async function fixture(t, fetchImpl = async () => { throw new Error("unexpected fetch"); }, timeout = 100) {
  const dir = await mkdtemp(join(tmpdir(), "provider-test-"));
  const databasePath = join(dir, "panel.sqlite");
  const store = new SqliteStore({ databasePath, secretKey: "provider-test-encryption-key" });
  t.after(() => store.close());
  const service = new FreeDomainsService({ store, fetchImpl, requestTimeoutMs: timeout });
  return { service, store, databasePath };
}

test("provider accounts encrypt both credentials and expose only safe metadata", async (t) => {
  const { service, store, databasePath } = await fixture(t);
  const account = service.createAccount({ provider: "dnshe", name: "DNSHE", apiKey: "key-sensitive", apiSecret: "secret-sensitive" });
  assert.deepEqual(Object.keys(account).sort(), ["capabilities", "id", "mode", "name", "provider"]);
  assert.equal(account.mode, "api");
  const row = store.database.prepare("SELECT * FROM domain_provider_accounts").get();
  assert.match(row.api_key, /^enc:v1:/);
  assert.match(row.api_secret, /^enc:v1:/);
  assert.equal(SqliteStore.hasEncryptedData(databasePath), true);
  assert.throws(() => new SqliteStore({ databasePath, secretKey: "wrong-key" }), /密钥/);
  assert.doesNotMatch(JSON.stringify(service.listAccounts()), /key-sensitive|secret-sensitive|enc:v1:/);
  service.deleteAccount(account.id);
  assert.deepEqual(service.listAccounts(), []);
});

test("DigitalPlat stores a manual per-account domain inventory with expiry and no network calls", async (t) => {
  const { service } = await fixture(t);
  const a = service.createAccount({ provider: "digitalplat", name: "Manual" });
  const b = service.createAccount({ provider: "digitalplat", name: "Other" });
  assert.equal(a.mode, "manual");
  assert.equal(a.capabilities.dns, false);
  const saved = service.importDomain(a.id, { name: "Demo.Example.NET", expiresAt: "2027-12-12", nameServers: ["ns.example.net"] });
  assert.equal(saved.name, "demo.example.net");
  assert.equal(saved.expiresAt, "2027-12-12");
  assert.equal((await service.listDomains(a.id)).length, 1);
  assert.deepEqual(await service.listDomains(b.id), []);
  assert.throws(() => service.importDomain(a.id, { name: "evil/path" }), /域名/);
  assert.throws(() => service.importDomain(a.id, { name: "valid.net", expiresAt: "2027-02-30" }), /到期/);
  await assert.rejects(service.listRecords(a.id, saved.name), /手动/);
  service.removeImportedDomain(a.id, saved.name);
  assert.deepEqual(await service.listDomains(a.id), []);
});

test("DNSHE follows cursor pagination and maps official domain and record fields", async (t) => {
  const requests = [];
  const { service } = await fixture(t, async (url, options) => {
    const u = new URL(url); requests.push(u);
    assert.equal(u.origin, "https://api005.dnshe.com");
    assert.equal(u.searchParams.get("m"), "domain_hub");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["X-API-Key"], "api-key");
    assert.equal(options.headers["X-API-Secret"], "api-secret");
    if (u.searchParams.get("endpoint") === "dns_records") {
      assert.equal(u.searchParams.get("subdomain_id"), "7");
      return json({ success: true, count: 1, records: [record] });
    }
    return u.searchParams.get("cursor_id") === "0"
      ? json({ success: true, subdomains: [domain], pagination: { mode: "cursor", cursor_id: 0, has_more: true, next_cursor_id: 7 } })
      : json({ success: true, subdomains: [{ ...domain, id: 8, full_domain: "other.example.net" }], pagination: { mode: "cursor", cursor_id: 7, has_more: false, next_cursor_id: null } });
  });
  const a = service.createAccount({ provider: "dnshe", name: "API", apiKey: "api-key", apiSecret: "api-secret" });
  const domains = await service.listDomains(a.id);
  assert.equal(domains.length, 2);
  assert.equal(domains[0].expiresAt, "2027-12-12");
  const records = await service.listRecords(a.id, domain.full_domain);
  assert.deepEqual(records[0], { id: "31", name: "demo.example.net", type: "A", content: "127.0.0.1", ttl: 600, priority: null });
  assert.equal(requests.length, 5);
});

test("DNSHE writes relative names with modify and verifies record/domain ownership before writes", async (t) => {
  const writes = [];
  const { service } = await fixture(t, async (url, options) => {
    const u = new URL(url);
    if (options.method === "POST") { writes.push({ action: u.searchParams.get("action"), body: JSON.parse(options.body) }); return json({ success: true, id: 31 }); }
    return u.searchParams.get("endpoint") === "subdomains"
      ? json({ success: true, subdomains: [domain] }) : json({ success: true, records: [record] });
  });
  const a = service.createAccount({ provider: "dnshe", name: "API", apiKey: "key", apiSecret: "secret" });
  await assert.rejects(service.saveRecord(a.id, "alien.net", { type: "A", name: "@", content: "127.0.0.2" }), /域名/);
  await assert.rejects(service.deleteRecord(a.id, domain.full_domain, "unknown"), /记录/);
  assert.equal(writes.length, 0);
  await service.saveRecord(a.id, domain.full_domain, { type: "MX", name: "mail", content: "mx.example.net", priority: 10, ttl: 600 });
  await service.saveRecord(a.id, domain.full_domain, { type: "TXT", name: "@", content: "verified", ttl: 600 }, "31");
  await service.deleteRecord(a.id, domain.full_domain, "31");
  assert.equal(writes[0].action, "create");
  assert.equal(writes[0].body.name, "mail");
  assert.equal(writes[0].body.subdomain_id, 7);
  assert.equal(writes[1].action, "modify");
  assert.equal(writes[1].body.id, 31);
  assert.equal(writes[2].action, "delete");
});

test("Gname signs sorted trimmed PHP-urlencoded parameters and maps actual paginated fields", async (t) => {
  const requests = [];
  const { service } = await fixture(t, async (url, options) => {
    const p = new URLSearchParams(options.body); requests.push({ url: String(url), p });
    assert.equal(new URL(url).origin, "https://api.gname.net");
    assert.equal(options.headers["Content-Type"], "application/x-www-form-urlencoded");
    const token = p.get("gntoken"); p.delete("gntoken");
    const encode = (v) => encodeURIComponent(v.trim()).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, "+");
    const signed = [...p.keys()].sort().map((key) => `${key}=${encode(p.get(key))}`).join("&") + "app-secret";
    assert.equal(token, createHash("md5").update(signed).digest("hex").toUpperCase());
    if (String(url).endsWith("/resolution/list")) return json({ code: 1, count: "1", page: 1, pagesize: 100, data: [{ id: "5", ym: "demo.net", zjt: "www", lx: "TXT", jxz: "a &~value", mx: "0", xlid: "0", zt: "1" }] });
    return json({ code: 1, count: "1", page: 1, pagesize: 100, data: [{ id: "2", ym: "demo.net", zt: "9992", dqsj: "2027-01-01", ymdns: "ns1.example.net,ns2.example.net" }] });
  });
  const a = service.createAccount({ provider: "gname", name: "API", apiKey: " app-id ", apiSecret: " app-secret " });
  const domains = await service.listDomains(a.id);
  assert.deepEqual(domains[0].nameServers, ["ns1.example.net", "ns2.example.net"]);
  assert.equal(domains[0].status, "9992");
  const records = await service.listRecords(a.id, "demo.net");
  assert.equal(records[0].ttl, null);
  assert.equal(records[0].name, "www.demo.net");
  assert.equal(records[0].content, "a &~value");
  assert.ok(requests.some((r) => r.url.endsWith("/domain/list")));
});

test("provider malformed pagination and structures fail instead of silently truncating", async (t) => {
  for (const response of [
    { success: true, subdomains: {}, pagination: null },
    { success: true, subdomains: [domain], pagination: { has_more: true, next_cursor_id: 0 } },
    { success: true, subdomains: [domain], pagination: { has_more: "false" } },
  ]) {
    const { service } = await fixture(t, async () => json(response));
    const a = service.createAccount({ provider: "dnshe", name: "API", apiKey: "key", apiSecret: "secret" });
    await assert.rejects(service.listDomains(a.id), /响应|分页/);
  }
});

test("provider request bounds include body reading, size limits and sanitized failures", async (t) => {
  const { service } = await fixture(t, async () => new Response(new ReadableStream({ start() {} })), 20);
  const a = service.createAccount({ provider: "dnshe", name: "API", apiKey: "key-sensitive", apiSecret: "secret-sensitive" });
  await assert.rejects(service.listDomains(a.id), /超时/);
  service.fetchImpl = async () => new Response("x".repeat(2 * 1024 * 1024 + 1));
  await assert.rejects(service.listDomains(a.id), /过大/);
  service.fetchImpl = async () => json({ success: false, message: "secret-sensitive key-sensitive" }, 403);
  await assert.rejects(service.listDomains(a.id), (e) => e.statusCode === 502 && !/sensitive/.test(e.message));
});

test("record validation rejects invalid address, out-of-domain names and unsupported types before network writes", async (t) => {
  let writes = 0;
  const { service } = await fixture(t, async (url, options) => {
    if (options.method === "POST") writes++;
    return json({ success: true, subdomains: [domain] });
  });
  const a = service.createAccount({ provider: "dnshe", name: "API", apiKey: "key", apiSecret: "secret" });
  for (const input of [
    { type: "A", name: "@", content: "invalid" },
    { type: "AAAA", name: "@", content: "127.0.0.1" },
    { type: "CNAME", name: "http://foreign.net", content: "target.net" },
    { type: "BOGUS", name: "@", content: "x" },
    { type: "MX", name: "@", content: "mail.net", priority: -1 },
  ]) await assert.rejects(service.saveRecord(a.id, domain.full_domain, input), (e) => e.statusCode === 400);
  assert.equal(writes, 0);
});

test("free domains controller decodes path parameters once and returns response envelopes", async (t) => {
  const { service } = await fixture(t);
  const controller = new FreeDomainsController({ freeDomainsService: service });
  const request = Readable.from([Buffer.from(JSON.stringify({ provider: "digitalplat", name: "Manual" }))]);
  const created = await controller.createAccount({ request });
  assert.equal(created.statusCode, 201);
  const accountId = encodeURIComponent(created.body.account.id);
  const imported = await controller.importDomain({ params: { accountId }, request: Readable.from([Buffer.from('{"name":"demo.net"}')]) });
  assert.equal(imported.body.domain.name, "demo.net");
  assert.equal((await controller.listDomains({ params: { accountId } })).body.domains.length, 1);
  await assert.rejects(controller.removeImportedDomain({ params: { accountId, domain: "%2564emo.net" } }), /域名/);
  await assert.rejects(controller.listDomains({ params: { accountId: "%zz" } }), (e) => e.statusCode === 400);
  assert.deepEqual((await controller.removeImportedDomain({ params: { accountId, domain: "%64emo.net" } })).body, { success: true });
});
