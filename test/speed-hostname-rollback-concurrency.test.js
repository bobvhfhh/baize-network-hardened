import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { SpeedDeployService } from "../src/services/cloudflare/speed-deploy-service.js";

const zoneId = "a".repeat(32);
const input = { zoneName: "example.com", accessDomain: "cdn.example.com", targetDomain: "origin.example.net",
  fallbackOrigin: "fallback.example.com", optimizedDomain: "preferred.example.net" };
const before = { id: "hostname-1", hostname: input.accessDomain, custom_origin_server: "previous.example.net",
  ssl: { method: "txt", type: "dv", settings: { min_tls_version: "1.3" } } };
const deployed = { ...before, custom_origin_server: input.targetDomain,
  ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } };

function fixture({ existing = true, current = deployed, writeResult = {}, writeError = false } = {}) {
  let hostname = existing ? structuredClone(before) : null;
  const writes = [];
  let attempted = false;
  const service = new SpeedDeployService({ cloudflareClient: {
    async get(path) {
      if (path.endsWith("/settings/ssl")) return { result: { id: "ssl", value: "strict" } };
      if (path.endsWith("/fallback_origin")) return { result: { origin: input.fallbackOrigin } };
      if (path.endsWith("/custom_hostnames")) return { result: hostname ? [structuredClone(hostname)] : [] };
      if (path.includes("/custom_hostnames/")) {
        if (!hostname || !path.endsWith(`/${hostname.id}`)) throw new HttpError(404, "not found");
        return { result: structuredClone(hostname) };
      }
      return { result: { name: input.zoneName } };
    },
    async patch(path, body) {
      if (path.endsWith("/settings/ssl")) return { result: { id: "ssl", value: "strict" } };
      writes.push({ method: "PATCH", path, body });
      if (attempted) { hostname = { ...hostname, ...body }; return { result: hostname }; }
      attempted = true;
      hostname = structuredClone(current);
      return { result: writeResult };
    },
    async post(path, body) {
      writes.push({ method: "POST", path, body });
      hostname = structuredClone(current);
      if (writeError) throw new HttpError(504, "confirmation lost");
      return { result: writeResult };
    },
    async put() { return { result: { origin: input.fallbackOrigin } }; },
    async deleteAny(path) { writes.push({ method: "DELETE", path }); hostname = null; },
  }, dnsRecordsService: {
    async listRecords() { return [
      { id: "fallback", type: "A", name: input.fallbackOrigin, proxied: true },
      { id: "access", type: "CNAME", name: input.accessDomain, content: input.optimizedDomain,
        ttl: 1, proxied: false, comment: "一键加速优选域名" },
    ]; },
  } });
  return { service, writes, hostname: () => hostname };
}

test("hostname rollback preserves a concurrent origin change and reports the conflict", async () => {
  const current = { ...deployed, custom_origin_server: "third-party.example.net" };
  const api = fixture({ current });
  await assert.rejects(api.service.deploy(zoneId, input), (error) => {
    assert.match(error.message, /已发生变化|冲突/);
    return true;
  });
  assert.deepEqual(api.hostname(), current);
  assert.equal(api.writes.length, 1);
});

test("an ambiguous POST cannot delete a same-name hostname created by another writer", async () => {
  const current = { ...deployed, id: "third-party-id" };
  const api = fixture({ existing: false, current, writeError: true });
  await assert.rejects(api.service.deploy(zoneId, input), (error) => {
    assert.match(error.message, /未确认|无法确认/);
    return true;
  });
  assert.deepEqual(api.hostname(), current);
  assert.equal(api.writes.some(({ method }) => method === "DELETE"), false);
});

test("rollback deletes only the POST response ID after reading and matching its configuration", async () => {
  const api = fixture({ existing: false, writeResult: { id: deployed.id, hostname: input.accessDomain,
    custom_origin_server: "unexpected.example.net", ssl: deployed.ssl } });
  await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 502 });
  assert.equal(api.hostname(), null);
  assert.deepEqual(api.writes.filter(({ method }) => method === "DELETE"), [
    { method: "DELETE", path: `zones/${zoneId}/custom_hostnames/hostname-1` },
  ]);
});
