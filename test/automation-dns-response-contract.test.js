import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { AutomationController } from "../src/controllers/automation-controller.js";
import { automationSettingsById } from "../src/services/cloudflare/automation-definitions.js";
import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";

const zoneId = "a".repeat(32);
const record = { id: "b".repeat(32), type: "A", name: "www.example.com", content: "127.0.0.1",
  ttl: 300, proxied: false, proxiable: true, comment: "existing note", tags: ["owner:operator"],
  settings: { ipv4_only: true } };

function fixture(pages) {
  const requests = [];
  const stored = structuredClone(pages);
  const client = new CloudflareClient({ authType: "api_token", apiToken: "synthetic-automation-dns-contract-token",
    async fetchImpl(url, options) {
      const path = url.pathname.slice("/client/v4/".length);
      const body = options.body ? JSON.parse(options.body) : undefined;
      requests.push({ method: options.method, path, body });
      let result;
      if (options.method === "PATCH") {
        const item = stored.flat().find((value) => value?.id === path.split("/").at(-1));
        if (item) Object.assign(item, body);
        result = item || {};
      } else if (path.endsWith("/dns_records")) {
        return Response.json({ success: true, result: stored[Number(url.searchParams.get("page") || 1) - 1],
          result_info: { total_pages: stored.length } });
      } else if (path === `zones/${zoneId}`) {
        result = { id: zoneId, name: "example.com" };
      } else if (/\/(firewall\/rules|pagerules)$/.test(path)) {
        result = [];
      } else if (path.endsWith("/cache/tiered_cache_smart_topology_enable")) {
        result = { value: "off" };
      } else {
        const id = path.split("/").at(-1);
        const definition = automationSettingsById.get(id);
        assert.ok(definition, `Unexpected read: ${path}`);
        result = { id, value: definition.toApi ? definition.toApi(definition.fallback) : definition.fallback };
      }
      return Response.json({ success: true, result });
    },
  });
  const service = new AutomationService({ cloudflareClient: client });
  const controller = new AutomationController({ automationService: service });
  return { service, requests, update() {
    return controller.updateDnsProxy({ params: { zoneId },
      request: Readable.from([Buffer.from('{"enabled":true}')]) });
  } };
}

for (const [label, malformed] of [
  ["null", null], ["empty object", {}], ["array", []], ["string", "invalid"],
  ["nonstring ID", { ...record, id: 123 }], ["missing type", { ...record, type: undefined }],
  ["missing name", { ...record, name: undefined }], ["nonstring content", { ...record, content: 123 }],
]) {
  test(`automation DNS proxy rejects ${label} on a later page before writing healthy records`, async () => {
    const api = fixture([[record], [malformed]]);
    await assert.rejects(api.update(), (error) => error.statusCode === 502 && /DNS.*格式异常/.test(error.message));
    assert.deepEqual(api.requests.filter(({ method }) => method !== "GET"), []);
  });

  test(`automation DNS state warns about ${label} instead of treating it as a usable list`, async () => {
    const api = fixture([[record], [malformed]]);
    const result = await api.service.readDnsProxyState(zoneId);
    assert.deepEqual(result.dnsProxy, { enabled: false, proxiableCount: 0, proxiedCount: 0 });
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /dns_records:.*DNS.*格式异常/);
    assert.doesNotMatch(result.warnings[0], /TypeError|Cannot read/);
  });
}

test("automation DNS proxy retains raw record metadata when enabling a valid record", async () => {
  const api = fixture([[record]]);
  const result = await api.update();
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.automation.dnsProxy, { enabled: true, proxiableCount: 1, proxiedCount: 1 });
  assert.deepEqual(result.body.automation.applied, [{ id: "proxy_dns_records", value: true, count: 1 }]);
  assert.deepEqual(api.requests.filter(({ method }) => method !== "GET"), [{ method: "PATCH",
    path: `zones/${zoneId}/dns_records/${record.id}`, body: { type: "A", name: "www.example.com", content: "127.0.0.1",
      ttl: 300, proxied: true, comment: "existing note", tags: ["owner:operator"], settings: { ipv4_only: true } } }]);
});

test("automation accepts an empty DNS list and preserves unsupported read-only record types", async () => {
  const api = fixture([[]]);
  const result = await api.update();
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.automation.applied, [{ id: "proxy_dns_records", value: true, count: 0 }]);
  assert.deepEqual(result.body.automation.warnings, []);
  const readOnly = fixture([[{ ...record, type: "CAA", content: '0 issue "example.com"', proxiable: false }]]);
  assert.deepEqual(await readOnly.service.readDnsProxyState(zoneId), {
    dnsProxy: { enabled: false, proxiableCount: 0, proxiedCount: 0 }, warnings: [],
  });
});
