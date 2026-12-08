import assert from "node:assert/strict";
import test from "node:test";

import { automationSettingDefinitions } from "../src/services/cloudflare/automation-definitions.js";
import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { CacheSettingsService } from "../src/services/cloudflare/cache-settings-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { SslSettingsService } from "../src/services/cloudflare/ssl-settings-service.js";

const zoneId = "a".repeat(32);

function fixture(Service, confirmation = (_id, value) => ({ value })) {
  const values = new Map(automationSettingDefinitions.map((definition) => [definition.id,
    definition.toApi ? definition.toApi(definition.fallback) : definition.fallback]));
  values.set("development_mode", "off");
  values.set("always_online", "off");
  const writes = [];
  const client = new CloudflareClient({ authType: "api_token", apiToken: "synthetic-zone-confirmation-token",
    async fetchImpl(url, options) {
      const path = url.pathname.slice("/client/v4/".length);
      const id = path.split("/").at(-1);
      if (options.method === "PATCH") {
        const { value } = JSON.parse(options.body);
        writes.push({ id, value });
        // Keep GET state unchanged so an ignored confirmation cannot appear successful.
        return Response.json({ success: true, result: confirmation(id, value) });
      }
      const result = path === `zones/${zoneId}` ? { id: zoneId, name: "example.com" }
        : /\/(dns_records|firewall\/rules|pagerules)$/.test(path) ? []
          : { id, value: values.get(id) ?? "off", editable: true };
      return Response.json({ success: true, result });
    },
  });
  return { service: new Service({ cloudflareClient: client }), writes };
}

const services = [
  ["automation", AutomationService, { http3: true }],
  ["cache", CacheSettingsService, { developmentMode: true }],
  ["SSL", SslSettingsService, { alwaysUseHttps: true }],
];

for (const [name, Service, input] of services) {
  for (const [label, confirmation] of [
    ["missing result", () => undefined], ["null result", () => null],
    ["empty result", () => ({})], ["array result", () => []],
    ["primitive result", () => "on"], ["wrong value", (id) => ({ id, value: "off" })],
    ["wrong ID", (_id, value) => ({ id: "unrelated_setting", value })],
  ]) {
    test(`${name} rejects an unconfirmed settings write: ${label}`, async () => {
      const api = fixture(Service, confirmation);
      await assert.rejects(api.service.updateSettings(zoneId, input), (error) => error.statusCode === 502);
      assert.equal(api.writes.length, 1);
    });
  }

  test(`${name} accepts a matching setting value without an optional ID`, async () => {
    const api = fixture(Service);
    await api.service.updateSettings(zoneId, input);
    assert.equal(api.writes.length, 1);
  });
}

for (const preset of ["security", "speed"]) {
  test(`automation ${preset} preset fails when all write confirmations are empty`, async () => {
    const api = fixture(AutomationService, () => ({}));
    await assert.rejects(api.service.applyPreset(zoneId, { preset }), (error) => error.statusCode === 502);
    assert.equal(api.writes.length, preset === "security" ? 12 : 9);
  });
}

test("automation preset counts only confirmed writes and reports the others as warnings", async () => {
  const api = fixture(AutomationService, (id, value) => id === "ssl" ? { id, value } : {});
  const result = await api.service.applyPreset(zoneId, { preset: "speed" });
  assert.deepEqual(result.applied, [{ id: "ssl", key: "ssl", value: "strict" }]);
  assert.equal(result.warnings.length, 8);
});

test("automation minify requires confirmation of all three requested switches", async () => {
  const api = fixture(AutomationService, (id) => ({ id, value: { html: "on", css: "on", js: "off" } }));
  await assert.rejects(api.service.updateSettings(zoneId, { minify: { html: true, css: true, js: true } }),
    (error) => error.statusCode === 502);
});

test("automation minify accepts matching switches in a different key order", async () => {
  const api = fixture(AutomationService, (id) => ({ id, value: { js: "on", css: "on", html: "on" } }));
  const result = await api.service.updateSettings(zoneId, { minify: { html: true, css: true, js: true } });
  assert.equal(result.applied.length, 1);
  assert.deepEqual(result.warnings, []);
});
