import assert from "node:assert/strict";
import test from "node:test";

import { CacheSettingsService } from "../src/services/cloudflare/cache-settings-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { SslSettingsService } from "../src/services/cloudflare/ssl-settings-service.js";

const zoneId = "a".repeat(32);

for (const [label, Service, input, rejectedId, delayedId, failure] of [
  ["cache", CacheSettingsService, { cacheLevel: "basic", alwaysOnline: false }, "cache_level", "always_online"],
  ["SSL", SslSettingsService, { ssl: "strict", alwaysUseHttps: false }, "ssl", "always_use_https"],
].flatMap((entry) => ["upstream", "confirmation"].map((failure) => [...entry, failure]))) {
  test(`${label} batch ${failure} failures wait for every started setting write before returning`, async () => {
    let finishDelayed;
    const delayed = new Promise((resolve) => { finishDelayed = resolve; });
    const completed = [];
    const client = new CloudflareClient({
      apiBaseUrl: "https://api.cloudflare.com/client/v4",
      apiToken: "synthetic-setting-settlement-token",
      authType: "api_token",
      async fetchImpl(url, options) {
        const id = new URL(url).pathname.split("/").at(-1);
        if (options.method === "GET") {
          const value = { cache_level: "basic", browser_cache_ttl: 14400, ssl: "strict", min_tls_version: "1.2" }[id] ?? "off";
          return Response.json({ success: true, result: { id, value } });
        }
        assert.equal(options.method, "PATCH");
        if (id === delayedId) {
          await delayed;
          completed.push(id);
          return Response.json({ success: true, result: { id, value: "off" } });
        }
        assert.equal(id, rejectedId);
        completed.push(id);
        if (failure === "confirmation") return Response.json({ success: true, result: {} });
        return Response.json({ success: false, errors: [{ message: "setting is read-only" }] }, { status: 403 });
      },
    });
    const service = new Service({ cloudflareClient: client });
    let settled = false;
    const updating = service.updateSettings(zoneId, input).then(
      () => { settled = true; return null; },
      (error) => { settled = true; return error; }
    );

    try {
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(completed, [rejectedId]);
      assert.equal(settled, false, "the HTTP operation must keep ownership until its remaining write settles");
    } finally {
      finishDelayed();
      await updating;
    }

    assert.deepEqual(completed, [rejectedId, delayedId]);
    const result = await updating;
    assert.ok(result, "a failed batch write must reject after every started write settles");
    assert.equal(result.statusCode, failure === "upstream" ? 403 : 502);
  });
}
