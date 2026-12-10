import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";
import { SpeedDeployService } from "../src/services/cloudflare/speed-deploy-service.js";

const zoneId = "a".repeat(32);
const dnsId = "b".repeat(32);
const fallbackId = "c".repeat(32);
const input = { zoneName: "example.com", accessDomain: "cdn.example.com", targetDomain: "source.example.net",
  fallbackOrigin: "fallback.example.com", optimizedDomain: "preferred.example.net", cacheTtl: "0" };
const originalHostname = { id: "hostname-1", hostname: input.accessDomain, status: "active",
  custom_origin_server: "previous-origin.example.net",
  ssl: { method: "txt", type: "dv", settings: { min_tls_version: "1.3", http2: "on" },
    status: "active", validation_records: [{ status: "approved" }] } };
const originalDns = { id: dnsId, type: "CNAME", name: input.accessDomain, content: "previous.example.net",
  ttl: 300, priority: 0, proxied: true, comment: "existing record" };

function fixture({ existingHostname = false, existingAccess = false, malformedAt = "",
  malformedResult = {}, emptyFallback = false, denyFallback = false, cleanupFailure = "", omitDnsComment = false,
  denyHostnameWrite = false, hostnameWriteStatus = 0, restoreResponse = "",
  unconfirmedSslRecovery = "", unconfirmedFallbackRecovery = "", dnsRecoveryResponse = "",
  accessSnapshot = originalDns } = {}) {
  const stored = { ssl: "full", fallback: emptyFallback ? "" : "previous-fallback.example.com",
    hostnames: new Map(), records: new Map([[fallbackId, { id: fallbackId, type: "A",
      name: input.fallbackOrigin, content: "127.0.0.1", ttl: 1, proxied: true }]]) };
  if (existingHostname) stored.hostnames.set(originalHostname.id, structuredClone(existingHostname === true ? originalHostname : existingHostname));
  if (existingAccess) stored.records.set(dnsId, structuredClone(accessSnapshot));
  const before = structuredClone(stored);
  const requests = [];
  let confirmationLost = false;
  const ok = (result) => Response.json({ success: true, result, result_info: { total_pages: 1 } });
  const fail = (message, status = 403) => Response.json({ success: false, errors: [{ message }] }, { status });
  const confirm = (kind, result) => {
    if (kind === malformedAt && !confirmationLost) {
      confirmationLost = true;
      return ok(malformedResult === "missing" ? undefined : malformedResult);
    }
    return ok(result);
  };
  const client = new CloudflareClient({ apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-recovery-token",
    async fetchImpl(url, options) {
      const parsed = new URL(url);
      const path = parsed.pathname.slice(1);
      const method = options.method;
      const body = options.body === undefined ? undefined : JSON.parse(options.body);
      requests.push({ method, path, body, query: Object.fromEntries(parsed.searchParams) });
      const endpoint = path.slice(`zones/${zoneId}`.length);
      if (method === "GET" && !endpoint) return ok({ name: input.zoneName });
      if (endpoint === "/settings/ssl") {
        if (method === "PATCH") {
          if (body.value !== "strict" && unconfirmedSslRecovery) {
            return ok(unconfirmedSslRecovery === "wrong-id"
              ? { id: "security_level", value: body.value }
              : unconfirmedSslRecovery === "wrong"
              ? { id: "ssl", value: "strict" }
              : {});
          }
          stored.ssl = body.value;
          return confirm("ssl", { id: "ssl", value: stored.ssl, editable: true });
        }
        assert.equal(method, "GET");
        return ok({ id: "ssl", value: stored.ssl, editable: true });
      }
      if (endpoint === "/custom_hostnames/fallback_origin") {
        if (method === "PUT") {
          if (denyFallback) return fail("fallback denied");
          if (body.origin !== input.fallbackOrigin && unconfirmedFallbackRecovery) {
            return ok(unconfirmedFallbackRecovery === "wrong"
              ? { origin: input.fallbackOrigin }
              : {});
          }
          stored.fallback = body.origin;
          return confirm("fallback", { origin: stored.fallback, status: "active" });
        } else if (method === "DELETE") {
          if (!stored.fallback) return fail("fallback not found", 404);
          stored.fallback = "";
        } else {
          assert.equal(method, "GET");
          if (!stored.fallback) return fail("fallback not found", 404);
        }
        return ok({ origin: stored.fallback, status: "active" });
      }
      if (endpoint === "/dns_records") {
        if (method === "GET") {
          if (confirmationLost && cleanupFailure === "dns-read") return fail("DNS recovery read denied");
          return ok([...stored.records.values()]);
        }
        assert.equal(method, "POST");
        const next = { id: dnsId, ...body };
        stored.records.set(dnsId, next);
        const confirmed = { ...next };
        if (omitDnsComment) delete confirmed.comment;
        return confirm("dns", confirmed);
      }
      if (endpoint.startsWith("/dns_records/")) {
        const id = endpoint.split("/").at(-1);
        if (method === "DELETE") {
          if (cleanupFailure === "dns-delete") return fail("DNS cleanup denied");
          if (cleanupFailure === "dns-delete-confirmation") return ok({ id: "d".repeat(32) });
          stored.records.delete(id);
          return ok({ id });
        }
        assert.equal(method, "PATCH");
        const next = { ...stored.records.get(id), ...body };
        if (body.content === originalDns.content && dnsRecoveryResponse) {
          Object.assign(next, {
            "wrong-id": { id: "d".repeat(32) },
            "wrong-type": { type: "A" },
            "wrong-name": { name: "other.example.com" },
            "wrong-content": { content: input.optimizedDomain },
            "wrong-proxied": { proxied: false },
            "wrong-ttl": { ttl: 1 },
            "wrong-comment": { comment: "一键加速优选域名" },
            "missing-ttl": { ttl: undefined },
            "null-ttl": { ttl: null },
            "missing-comment": { comment: undefined },
            "null-comment": { comment: null },
            "empty-comment": { comment: "" },
            "comment-case-only": { comment: originalDns.comment.toUpperCase() },
            "case-only": { name: originalDns.name.toUpperCase(), content: originalDns.content.toUpperCase() },
          }[dnsRecoveryResponse]);
        }
        stored.records.set(id, next);
        return confirm("dns", next);
      }
      if (endpoint === "/custom_hostnames") {
        if (method === "GET") {
          assert.equal(parsed.searchParams.get("hostname"), input.accessDomain);
          if (confirmationLost && cleanupFailure === "hostname-read") return fail("hostname recovery read denied");
          return ok([...stored.hostnames.values()]);
        }
        assert.equal(method, "POST");
        const next = { id: originalHostname.id, status: "pending", ...body };
        stored.hostnames.set(next.id, next);
        return confirm("hostname", next);
      }
      if (endpoint.startsWith("/custom_hostnames/")) {
        const id = endpoint.split("/").at(-1);
        if (method === "GET") {
          if (confirmationLost && cleanupFailure === "hostname-read") return fail("hostname recovery read denied");
          return stored.hostnames.has(id) ? ok(stored.hostnames.get(id)) : fail("hostname not found", 404);
        }
        if (method === "DELETE") {
          if (cleanupFailure === "hostname-delete") return fail("hostname cleanup denied");
          stored.hostnames.delete(id);
          return ok({ id });
        }
        assert.equal(method, "PATCH");
        if (denyHostnameWrite) return fail("hostname write denied", hostnameWriteStatus || 403);
        if (confirmationLost && cleanupFailure === "hostname-restore") return fail("hostname restore denied");
        const current = stored.hostnames.get(id);
        const next = { ...current, ...body, ssl: { ...current.ssl, ...body.ssl } };
        if (confirmationLost && restoreResponse === "wrong-origin") next.custom_origin_server = current.custom_origin_server;
        if (confirmationLost && restoreResponse === "wrong-ssl") next.ssl = current.ssl;
        stored.hostnames.set(id, next);
        if (confirmationLost && cleanupFailure === "hostname-restore-confirmation") return ok({});
        if (confirmationLost && restoreResponse === "wrong-id") return ok({ ...next, id: "hostname-other" });
        if (confirmationLost && restoreResponse === "wrong-hostname") return ok({ ...next, hostname: "other.example.com" });
        return confirm("hostname", next);
      }
      assert.fail(`Unexpected ${method} ${path}`);
    },
  });
  return { stored, before, requests,
    writes: () => requests.filter(({ method }) => method !== "GET"),
    service: new SpeedDeployService({ cloudflareClient: client, dnsRecordsService: new DnsRecordsService({ cloudflareClient: client }) }) };
}

for (const id of ["security_level", "", " "]) {
  test(`speed SSL write rejects a mismatched setting ID ${JSON.stringify(id)} and restores the prior state`, async () => {
    const api = fixture({ existingAccess: true, malformedAt: "ssl", malformedResult: { id, value: "strict" } });
    await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 502 });
    assert.deepEqual(api.stored, api.before);
    assert.equal(api.writes().some(({ path }) => path.endsWith("/fallback_origin")), false);
    assert.equal(api.writes().some(({ path }) => path.endsWith("/custom_hostnames")), false);
  });
}

test("speed SSL restoration reports another setting ID and continues DNS and fallback compensation", async () => {
  const api = fixture({ existingAccess: true, existingHostname: true, denyHostnameWrite: true,
    unconfirmedSslRecovery: "wrong-id" });
  await assert.rejects(api.service.deploy(zoneId, input), (error) => {
    assert.equal(error.statusCode, 403);
    assert.match(error.message, /hostname write denied/);
    assert.match(error.message, /恢复失败/);
    assert.match(error.message, /SSL：/);
    return true;
  });
  assert.deepEqual(api.stored.records, api.before.records);
  assert.equal(api.stored.fallback, api.before.fallback);
  assert.deepEqual(api.stored.hostnames, api.before.hostnames);
  assert.equal(api.stored.ssl, "strict");
});

for (const existingAccess of [false, true]) {
  for (const [label, change] of [
    ["wrong type", { type: "A" }], ["wrong name", { name: "other.example.com" }],
    ["wrong content", { content: originalDns.content }], ["wrong proxy state", { proxied: true }],
    ["wrong TTL", { ttl: 300 }],
    ...(existingAccess ? [["wrong ID", { id: "d".repeat(32) }]] : []),
  ]) {
    test(`unconfirmed access DNS ${existingAccess ? "update" : "create"}: ${label} stops deployment and restores resources`, async () => {
      const api = fixture({ existingAccess, malformedAt: "dns", malformedResult: { ...originalDns,
        content: input.optimizedDomain, proxied: false, ttl: 1, comment: "一键加速优选域名", ...change } });
      await assert.rejects(api.service.deploy(zoneId, input), (error) => error.statusCode === 502);
      assert.deepEqual(api.stored, api.before);
      assert.equal(api.writes().some(({ path }) => path.endsWith("/settings/ssl")), false);
    });
  }
}

for (const existingHostname of [false, true]) {
  for (const [label, change] of [
    ["wrong hostname", { hostname: "other.example.com" }],
    ["wrong origin", { custom_origin_server: originalHostname.custom_origin_server }],
    ["wrong SSL", { ssl: originalHostname.ssl }],
    ...(existingHostname ? [["wrong ID", { id: "hostname-other" }]] : []),
  ]) {
    test(`unconfirmed hostname ${existingHostname ? "update" : "create"}: ${label} restores the prior deployment`, async () => {
      const api = fixture({ existingAccess: true, existingHostname, malformedAt: "hostname",
        malformedResult: { id: originalHostname.id, hostname: input.accessDomain,
          custom_origin_server: input.targetDomain, status: "pending",
          ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } }, ...change } });
      await assert.rejects(api.service.deploy(zoneId, input), (error) => error.statusCode === 502);
      if (!existingHostname && label === "wrong hostname") {
        assert.equal(api.stored.hostnames.size, 1);
        assert.equal(api.writes().some(({ method, path }) => method === "DELETE" && path.includes("/custom_hostnames/")), false);
        assert.deepEqual(api.stored.records, api.before.records);
        assert.equal(api.stored.ssl, api.before.ssl);
        assert.equal(api.stored.fallback, api.before.fallback);
      } else {
        assert.deepEqual(api.stored, api.before);
      }
    });
  }
}

test("hostname confirmation read failure reports recovery errors and restores DNS and settings", async () => {
  const api = fixture({ existingAccess: true, malformedAt: "hostname", cleanupFailure: "hostname-read",
    malformedResult: { id: originalHostname.id, hostname: input.accessDomain } });
  await assert.rejects(api.service.deploy(zoneId, input), (error) => {
    assert.equal(error.statusCode, 403);
    assert.match(error.message, /hostname recovery read denied/);
    assert.match(error.message, /恢复失败/);
    return true;
  });
  assert.deepEqual(api.stored.records, api.before.records);
  assert.equal(api.stored.ssl, api.before.ssl);
  assert.equal(api.stored.fallback, api.before.fallback);
});

for (const existingHostname of [false, true]) {
  for (const [label, change] of [
    ["origin", { custom_origin_server: undefined }], ["SSL", { ssl: undefined }],
  ]) {
    test(`hostname ${existingHostname ? "update" : "create"} rereads omitted optional ${label} before confirming`, async () => {
      const api = fixture({ existingAccess: true, existingHostname, malformedAt: "hostname",
        malformedResult: { id: originalHostname.id, hostname: input.accessDomain,
          custom_origin_server: input.targetDomain,
          ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } }, ...change } });
      const result = await api.service.deploy(zoneId, input);
      assert.equal(result.customHostname.customOriginServer, input.targetDomain);
      assert.equal(api.requests.filter(({ method, path }) => method === "GET" && path.endsWith("/custom_hostnames")).length, 2);
    });
  }
}

for (const dnsRecoveryResponse of ["wrong-id", "wrong-type", "wrong-name", "wrong-content", "wrong-proxied", "wrong-ttl", "wrong-comment",
  "missing-ttl", "null-ttl", "missing-comment", "null-comment", "empty-comment", "comment-case-only"]) {
  test(`DNS restoration reports ${dnsRecoveryResponse} confirmation and completes the other compensation`, async () => {
    const api = fixture({ existingAccess: true, existingHostname: true, denyHostnameWrite: true, dnsRecoveryResponse });
    await assert.rejects(api.service.deploy(zoneId, input), (error) => {
      assert.equal(error.statusCode, 403);
      assert.match(error.message, /hostname write denied/);
      assert.match(error.message, /恢复失败/);
      assert.match(error.message, /DNS：Cloudflare DNS 记录恢复结果未确认。/);
      return true;
    });
    assert.deepEqual(api.stored.hostnames, api.before.hostnames);
    assert.equal(api.stored.ssl, api.before.ssl);
    assert.equal(api.stored.fallback, api.before.fallback);
    const restoration = api.writes().filter(({ method, path }) => method === "PATCH" && path.endsWith(`/dns_records/${dnsId}`)).at(-1);
    assert.equal(restoration.body.content, originalDns.content);
    if (dnsRecoveryResponse === "wrong-content") assert.equal(api.stored.records.get(dnsId).content, input.optimizedDomain);
    if (dnsRecoveryResponse === "wrong-ttl") assert.equal(api.stored.records.get(dnsId).ttl, 1);
    if (dnsRecoveryResponse === "wrong-comment") assert.equal(api.stored.records.get(dnsId).comment, "一键加速优选域名");
  });
}

for (const [label, comment] of [["missing", undefined], ["null", null], ["empty", ""]]) {
  test(`DNS restoration confirms a ${label} original comment as empty`, async () => {
    const api = fixture({ existingAccess: true, existingHostname: true, denyHostnameWrite: true,
      accessSnapshot: { ...originalDns, comment } });
    await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 403, message: "hostname write denied" });
    assert.equal(api.stored.records.get(dnsId).comment, "");
    assert.equal(api.stored.records.get(dnsId).ttl, 300);
  });
}

for (const dnsRecoveryResponse of ["", "case-only"]) {
  test(`confirmed DNS restoration ${dnsRecoveryResponse || "unchanged case"} retains only the original hostname error`, async () => {
    const api = fixture({ existingAccess: true, existingHostname: true, denyHostnameWrite: true, dnsRecoveryResponse });
    await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 403, message: "hostname write denied" });
    assert.equal(api.stored.records.get(dnsId).content.toLowerCase(), originalDns.content);
    assert.equal(api.stored.records.get(dnsId).name.toLowerCase(), originalDns.name);
    assert.deepEqual(api.stored.hostnames, api.before.hostnames);
    assert.equal(api.stored.ssl, api.before.ssl);
    assert.equal(api.stored.fallback, api.before.fallback);
  });
}

for (const malformedAt of ["hostname", "dns"]) {
  test(`new DNS deletion rejects an unrelated confirmed ID after ${malformedAt} failure`, async () => {
    const api = fixture({ malformedAt, cleanupFailure: "dns-delete-confirmation",
      ...(malformedAt === "hostname" ? { malformedResult: { id: originalHostname.id,
        hostname: input.accessDomain, custom_origin_server: "unexpected.example.net", ssl: originalHostname.ssl } } : {}) });
    await assert.rejects(api.service.deploy(zoneId, input), (error) => {
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /恢复失败/);
      assert.match(error.message, /DNS：Cloudflare DNS 记录删除结果未确认。/);
      return true;
    });
    assert.equal(api.stored.records.has(dnsId), true);
    assert.deepEqual(api.stored.hostnames, api.before.hostnames);
    assert.equal(api.stored.ssl, api.before.ssl);
    assert.equal(api.stored.fallback, api.before.fallback);
  });
}

for (const [kind, badConfirmation] of [
  ["SSL", "unconfirmedSslRecovery"],
  ["SaaS 回退源", "unconfirmedFallbackRecovery"],
]) {
  for (const responseKind of ["empty", "wrong"]) {
    test(`${kind} recovery ${responseKind} confirmation is reported and remaining resources are restored`, async () => {
      const options = {
        denyHostnameWrite: true,
        existingAccess: true,
        existingHostname: true,
        hostnameWriteStatus: 502,
        [badConfirmation]: responseKind,
      };
      const api = fixture(options);
      await assert.rejects(api.service.deploy(zoneId, input), (error) => {
        assert.equal(error.statusCode, 502);
        assert.match(error.message, /恢复失败/);
        assert.ok(error.message.includes(kind));
        return true;
      });
      assert.deepEqual(api.stored.records, api.before.records);
      assert.deepEqual(api.stored.hostnames, api.before.hostnames);
      if (kind === "SSL") {
        assert.equal(api.stored.ssl, "strict");
        assert.equal(api.stored.fallback, api.before.fallback);
      } else {
        assert.equal(api.stored.ssl, api.before.ssl);
        assert.equal(api.stored.fallback, input.fallbackOrigin);
      }
    });
  }
}

for (const [kind, responses] of [
  ["ssl", [
    ["missing result", "missing"], ["null result", null], ["empty object", {}],
    ["array", []], ["primitive", "strict"], ["wrong value", { id: "ssl", value: "full" }],
    ["numeric ID", { id: 123, value: "strict" }], ["null ID", { id: null, value: "strict" }],
  ]],
  ["fallback", [
    ["missing result", "missing"], ["null result", null], ["empty object", {}],
    ["array", []], ["primitive", input.fallbackOrigin],
    ["wrong origin", { origin: "other.example.com" }], ["non-string origin", { origin: 123 }],
  ]],
]) {
  for (const [label, malformedResult] of responses) {
    test(`unconfirmed ${kind} write restores existing deployment and stops hostname writes: ${label}`, async () => {
      const api = fixture({ existingAccess: true, existingHostname: true, malformedAt: kind, malformedResult });
      await assert.rejects(api.service.deploy(zoneId, input), (error) => {
        assert.equal(error.statusCode, 502);
        assert.match(error.message, /重新读取/);
        return true;
      });
      assert.deepEqual(api.stored, api.before);
      assert.equal(api.writes().some(({ path }) => path.endsWith("/custom_hostnames") || path.endsWith("/hostname-1")), false);
      assert.deepEqual(api.writes().filter(({ path }) => path.endsWith("/settings/ssl")).map(({ body }) => body),
        [{ value: "strict" }, { value: "full" }]);
      assert.deepEqual(api.writes().filter(({ path }) => path.endsWith("/fallback_origin")).map(({ body }) => body),
        kind === "fallback" ? [{ origin: input.fallbackOrigin }, { origin: "previous-fallback.example.com" }] : []);
    });
  }

  test(`missing ${kind} confirmation removes new DNS and restores an initially empty fallback`, async () => {
    const api = fixture({ emptyFallback: true, malformedAt: kind, malformedResult: "missing" });
    await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 502 });
    assert.deepEqual(api.stored, api.before);
    assert.equal(api.writes().some(({ path }) => path.endsWith("/custom_hostnames")), false);
    assert.equal(api.writes().some(({ method, path }) => method === "DELETE" && path.endsWith(`/dns_records/${dnsId}`)), true);
    assert.equal(api.writes().some(({ method, path }) => method === "DELETE" && path.endsWith("/fallback_origin")), kind === "fallback");
  });
}

test("confirmed SSL and fallback writes complete deployment with normalized upstream values", async () => {
  const api = fixture();
  const result = await api.service.deploy(zoneId, input);
  assert.deepEqual(result.sslSetting, { id: "ssl", value: "strict", editable: true });
  assert.deepEqual(result.fallbackOrigin, { origin: input.fallbackOrigin, status: "active" });
  assert.equal(result.customHostname.hostname, input.accessDomain);
  assert.equal(api.stored.ssl, "strict");
  assert.equal(api.stored.fallback, input.fallbackOrigin);
  assert.equal(api.stored.hostnames.size, 1);
});

test("confirmed SSL without an optional ID retains normalization and editability", async () => {
  const api = fixture({ malformedAt: "ssl", malformedResult: { value: "strict", editable: false } });
  const result = await api.service.deploy(zoneId, input);
  assert.deepEqual(result.sslSetting, { id: "ssl", value: "strict", editable: false });
});

test("confirmed fallback without an optional status retains normalization", async () => {
  const api = fixture({ malformedAt: "fallback", malformedResult: { origin: input.fallbackOrigin } });
  const result = await api.service.deploy(zoneId, input);
  assert.deepEqual(result.fallbackOrigin, { origin: input.fallbackOrigin, status: "configured" });
});

test("empty fallback plus a rejected PUT does not report failed restoration for DELETE 404", async () => {
  const api = fixture({ emptyFallback: true, denyFallback: true });
  await assert.rejects(api.service.deploy(zoneId, input), (error) => {
    assert.equal(error.statusCode, 403);
    assert.match(error.message, /fallback denied/);
    assert.doesNotMatch(error.message, /恢复失败/);
    return true;
  });
  assert.deepEqual(api.stored, api.before);
});

test("multiple access DNS records fail preflight without compensation writes", async () => {
  const api = fixture({ existingAccess: true });
  const extraId = "d".repeat(32);
  api.stored.records.set(extraId, { ...originalDns, id: extraId, type: "A", content: "127.0.0.2" });
  const before = structuredClone(api.stored);
  await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 409 });
  assert.deepEqual(api.writes(), []);
  assert.deepEqual(api.stored, before);
});

for (const existingHostname of [false, true]) {
  for (const [label, malformedResult] of [["empty object", {}], ["missing result", "missing"], ["null result", null]]) {
    test(`unconfirmed hostname ${existingHostname ? "PATCH restores" : "POST retains an unidentified"} resource: ${label}`, async () => {
      const api = fixture({ existingHostname, malformedAt: "hostname", malformedResult });
      await assert.rejects(api.service.deploy(zoneId, input), (error) => {
        assert.equal(error.statusCode, 502);
        if (!existingHostname) assert.match(error.message, /创建结果未确认.*无法确认/);
        return true;
      });
      assert.deepEqual(api.stored.records, api.before.records);
      assert.equal(api.stored.ssl, api.before.ssl);
      assert.equal(api.stored.fallback, api.before.fallback);
      if (existingHostname) {
        assert.deepEqual(api.stored.hostnames, api.before.hostnames);
        assert.ok(api.requests.some(({ method, path }) => method === "GET" && path.endsWith("/custom_hostnames/hostname-1")));
        const restoration = api.writes().filter(({ method, path }) => method === "PATCH" && path.endsWith("/hostname-1")).at(-1);
        assert.deepEqual(restoration.body, { custom_origin_server: originalHostname.custom_origin_server,
          ssl: { method: "txt", type: "dv", settings: { min_tls_version: "1.3", http2: "on" } } });
      } else {
        assert.equal(api.stored.hostnames.size, 1);
        assert.equal(api.writes().some(({ method, path }) => method === "DELETE" && path.includes("/custom_hostnames/")), false);
      }
    });
  }
}

test("unconfirmed DNS creation is rediscovered by name and removed", async () => {
  const api = fixture({ malformedAt: "dns" });
  await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 502 });
  assert.deepEqual(api.stored, api.before);
  assert.deepEqual(api.writes().map(({ method }) => method), ["POST", "DELETE"]);
});

test("confirmed new DNS IDs remain cleanable when the response omits optional comments", async () => {
  const api = fixture({ malformedAt: "hostname", omitDnsComment: true, malformedResult: {
    id: originalHostname.id, hostname: input.accessDomain, custom_origin_server: "unexpected.example.net", ssl: originalHostname.ssl,
  } });
  await assert.rejects(api.service.deploy(zoneId, input), (error) => {
    assert.equal(error.statusCode, 502);
    assert.doesNotMatch(error.message, /恢复失败/);
    return true;
  });
  assert.deepEqual(api.stored, api.before);
});

test("a rejected hostname PATCH skips restoration when its current configuration is unchanged", async () => {
  const api = fixture({ existingHostname: true, denyHostnameWrite: true });
  await assert.rejects(api.service.deploy(zoneId, input), (error) => {
    assert.equal(error.statusCode, 403);
    assert.match(error.message, /hostname write denied/);
    assert.doesNotMatch(error.message, /恢复失败/);
    return true;
  });
  assert.deepEqual(api.stored, api.before);
  assert.equal(api.writes().filter(({ method, path }) => method === "PATCH" && path.endsWith("/hostname-1")).length, 1);
});

test("incomplete existing hostname snapshots stop deployment before any write", async () => {
  const missingOrigin = structuredClone(originalHostname);
  delete missingOrigin.custom_origin_server;
  const missingSsl = structuredClone(originalHostname);
  delete missingSsl.ssl;
  const missingSettings = structuredClone(originalHostname);
  delete missingSettings.ssl.settings;
  const missingTls = structuredClone(originalHostname);
  delete missingTls.ssl.settings.min_tls_version;
  for (const existingHostname of [missingOrigin, { ...originalHostname, custom_origin_server: "" },
    missingSsl, missingSettings, missingTls]) {
    const api = fixture({ existingHostname });
    await assert.rejects(api.service.deploy(zoneId, input), { statusCode: 502 });
    assert.deepEqual(api.writes(), []);
    assert.deepEqual(api.stored, api.before);
  }
});

for (const restoreResponse of ["wrong-id", "wrong-hostname", "wrong-origin", "wrong-ssl"]) {
  test(`hostname restoration rejects a ${restoreResponse} confirmation`, async () => {
    const api = fixture({ existingHostname: true, malformedAt: "hostname", restoreResponse });
    await assert.rejects(api.service.deploy(zoneId, input), (error) => {
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /恢复失败/);
      assert.match(error.message, /自定义主机名/);
      return true;
    });
    assert.deepEqual(api.stored.records, api.before.records);
    assert.equal(api.stored.ssl, api.before.ssl);
    assert.equal(api.stored.fallback, api.before.fallback);
  });
}

for (const cleanupFailure of ["hostname-read", "hostname-delete", "hostname-restore", "hostname-restore-confirmation", "dns-read", "dns-delete"]) {
  test(`unconfirmed write recovery reports ${cleanupFailure} failures and continues other compensation`, async () => {
    const dnsFailure = cleanupFailure.startsWith("dns-");
    const api = fixture({ existingHostname: cleanupFailure.startsWith("hostname-restore"),
      malformedAt: dnsFailure ? "dns" : "hostname", cleanupFailure,
      ...(cleanupFailure === "hostname-delete" ? { malformedResult: { id: originalHostname.id,
        hostname: input.accessDomain, custom_origin_server: "unexpected.example.net", ssl: originalHostname.ssl } } : {}) });
    await assert.rejects(api.service.deploy(zoneId, input), (error) => {
      assert.equal(error.statusCode, 502);
      assert.match(error.message, /恢复失败/);
      assert.match(error.message, cleanupFailure.endsWith("confirmation") ? /返回格式异常/ : /denied/);
      assert.match(error.message, dnsFailure ? /DNS/ : /自定义主机名/);
      return true;
    });
    assert.equal(api.stored.ssl, api.before.ssl);
    assert.equal(api.stored.fallback, api.before.fallback);
    if (!dnsFailure) assert.deepEqual(api.stored.records, api.before.records);
  });
}
