import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { AutomationController } from "../src/controllers/automation-controller.js";
import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";

const zoneId = "a".repeat(32);

function fixture({ writable = [] } = {}) {
  const requests = [];
  const values = new Map();
  const initialValues = {
    challenge_ttl: 1800,
    browser_cache_ttl: 7200,
    minify: { html: "off", css: "off", js: "off" },
  };
  const client = new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken: "synthetic-automation-preset-token",
    authType: "api_token",
    async fetchImpl(url, options) {
      const path = new URL(url).pathname.slice("/client/v4/".length);
      requests.push({ method: options.method, path });
      const settingId = path.split("/").at(-1);

      if (options.method === "PATCH") {
        if (!writable.includes(settingId)) {
          return Response.json({ success: false, errors: [{ message: "setting is read-only" }] }, { status: 403 });
        }
        values.set(settingId, JSON.parse(options.body).value);
      }

      const result = path === `zones/${zoneId}`
        ? { id: zoneId, name: "alpha.test" }
        : /\/(dns_records|firewall\/rules|pagerules)$/.test(path)
          ? []
          : { id: settingId, value: values.get(settingId) ?? initialValues[settingId] ?? "off", editable: writable.includes(settingId) };
      return Response.json({ success: true, result });
    },
  });
  const controller = new AutomationController({ automationService: new AutomationService({ cloudflareClient: client }) });
  return {
    requests, values,
    apply(preset) {
      return controller.applyPreset({
        params: { zoneId },
        request: Readable.from([Buffer.from(JSON.stringify({ preset }))]),
      });
    },
  };
}

for (const [preset, count] of [["security", 12], ["speed", 9]]) {
  test(`automation ${preset} preset reports failure when every setting write is rejected`, async () => {
    const panel = fixture();

    await assert.rejects(panel.apply(preset), (error) => error.statusCode === 502);
    assert.equal(panel.requests.length, count);
    assert.ok(panel.requests.every(({ method }) => method === "PATCH"));
    assert.equal(panel.values.size, 0);
  });
}

test("partially applied automation presets retain applied settings and individual warnings", async () => {
  const panel = fixture({ writable: ["security_level", "ssl"] });
  const result = await panel.apply("speed");

  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.automation.applied, [
    { id: "security_level", key: "securityLevel", value: "low" },
    { id: "ssl", key: "ssl", value: "strict" },
  ]);
  assert.equal(result.body.automation.warnings.length, 7);
  assert.equal(result.body.automation.settings.securityLevel.value, "low");
  assert.equal(result.body.automation.settings.ssl.value, "strict");
});

for (const preset of ["unknown", "constructor", "toString", "__proto__"]) {
  test(`invalid automation preset is rejected before contacting Cloudflare: ${preset}`, async () => {
    const panel = fixture();
    await assert.rejects(panel.apply(preset), (error) => error.statusCode === 400);
    assert.deepEqual(panel.requests, []);
  });
}
