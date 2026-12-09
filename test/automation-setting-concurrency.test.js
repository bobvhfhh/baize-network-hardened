import assert from "node:assert/strict";
import test from "node:test";

import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { automationSettingsById } from "../src/services/cloudflare/automation-definitions.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";

const zoneId = "a".repeat(32);
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function fixture() {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const values = new Map([["security_level", "medium"]]);
  const writes = [];
  const ok = (result) => Response.json({ success: true, result, result_info: { total_pages: 1 } });
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-setting-concurrency-token",
    async fetchImpl(url, options) {
      const [, , zone, ...segments] = url.pathname.split("/");
      const endpoint = segments.join("/");
      if (options.method === "GET") {
        if (!endpoint) return ok({ id: zone, name: "example.com" });
        if (endpoint === "dns_records" || endpoint === "firewall/rules" || endpoint === "pagerules") return ok([]);
        if (endpoint === "cache/tiered_cache_smart_topology_enable") return ok({ value: "off" });
        const id = segments[1];
        const definition = automationSettingsById.get(id);
        assert.ok(definition, `Unexpected read: ${endpoint}`);
        return ok({ id, value: values.get(id) ?? (definition.toApi ? definition.toApi(definition.fallback) : definition.fallback) });
      }

      assert.equal(options.method, "PATCH");
      const id = segments.at(-1);
      const body = JSON.parse(options.body);
      writes.push({ id, body });
      if (writes.length === 1) {
        entered.resolve();
        await release.promise;
      }
      values.set(id, body.value);
      return ok({ id, value: body.value });
    },
  });
  return { service: new AutomationService({ cloudflareClient: client }), entered: entered.promise, release: release.resolve, writes, values };
}

test("concurrent automation setting writes serialize and preserve the later requested value", async () => {
  const api = fixture();
  const first = api.service.updateSettings(zoneId, { securityLevel: "low" });
  await api.entered;
  const second = api.service.updateSettings(zoneId, { securityLevel: "high" });
  await nextTurn();
  assert.equal(api.writes.length, 1, "the later settings write waits for the earlier request");
  api.release();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.settings.securityLevel.value, "low");
  assert.equal(secondResult.settings.securityLevel.value, "high");
  assert.equal(api.values.get("security_level"), "high");
  assert.deepEqual(api.writes.map(({ id, body }) => [id, body.value]), [["security_level", "low"], ["security_level", "high"]]);
});

test("an automation preset holds the settings queue before a later individual setting write", async () => {
  const api = fixture();
  const preset = api.service.applyPreset(zoneId, { preset: "security" });
  await api.entered;
  const later = api.service.updateSettings(zoneId, { securityLevel: "low" });
  await nextTurn();
  assert.equal(api.writes.length, 1, "the individual setting waits for the preset");
  api.release();
  const [, laterResult] = await Promise.all([preset, later]);
  assert.equal(laterResult.settings.securityLevel.value, "low");
  assert.equal(api.values.get("security_level"), "low");
});
