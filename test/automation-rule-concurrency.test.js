import assert from "node:assert/strict";
import test from "node:test";

import { AutomationService } from "../src/services/cloudflare/automation-service.js";
import { automationSettingsById } from "../src/services/cloudflare/automation-definitions.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";

const zoneId = "a".repeat(32);
const otherZoneId = "b".repeat(32);
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function fixture({ loseFirstConfirmation = false } = {}) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const records = new Map();
  const writes = [];
  const ok = (result) => Response.json({ success: true, result, result_info: { total_count: 0, total_pages: 1 } });
  const rulesFor = (zone, kind) => {
    const key = `${zone.toLowerCase()}:${kind}`;
    if (!records.has(key)) records.set(key, []);
    return records.get(key);
  };
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-concurrency-token",
    async fetchImpl(url, options) {
      const [, , zone, ...segments] = new URL(url).pathname.split("/");
      const endpoint = segments.join("/");
      const kind = endpoint.startsWith("firewall/rules") ? "firewall/rules" : "pagerules";
      if (options.method === "GET") {
        if (!endpoint) return ok({ id: zone, name: "example.com" });
        if (endpoint === "dns_records") return ok([]);
        if (endpoint === "cache/tiered_cache_smart_topology_enable") return ok({ value: "off" });
        if (endpoint.startsWith("settings/")) {
          const id = segments[1];
          const definition = automationSettingsById.get(id);
          assert.ok(definition, `Unexpected setting: ${id}`);
          return ok({ id, value: definition.toApi ? definition.toApi(definition.fallback) : definition.fallback });
        }
        assert.ok(endpoint === "firewall/rules" || endpoint === "pagerules", `Unexpected GET: ${endpoint}`);
        return ok(structuredClone(rulesFor(zone, kind)));
      }

      const body = JSON.parse(options.body);
      writes.push({ method: options.method, zone: zone.toLowerCase(), kind, body });
      const firstWrite = writes.length === 1;
      if (firstWrite) {
        entered.resolve();
        await release.promise;
      }
      const rules = rulesFor(zone, kind);
      if (options.method === "POST") {
        const rule = { id: String(rules.length + 1).padStart(32, "0"), ...body };
        rules.push(rule);
        return ok(firstWrite && loseFirstConfirmation ? undefined : rule);
      }
      assert.equal(options.method, "PATCH");
      const rule = rules.find((item) => item.id === segments.at(-1));
      assert.ok(rule, `Unknown rule: ${endpoint}`);
      Object.assign(rule, body);
      return ok(rule);
    },
  });
  return { service: new AutomationService({ cloudflareClient: client }), entered: entered.promise,
    release: release.resolve, writes, rulesFor };
}

for (const [label, method, key, kind, stateKey] of [
  ["firewall", "updateFirewallToggle", "blockQueryParams", "firewall/rules", "firewall"],
  ["page rule", "updatePageRuleToggle", "cacheAllPages", "pagerules", "pageRules"],
]) {
  test(`concurrent automation ${label} enable requests create one managed rule`, async () => {
    const api = fixture();
    const first = api.service[method](zoneId, key, { enabled: true });
    await api.entered;
    const second = api.service[method](zoneId.toUpperCase(), key, { enabled: true });
    await nextTurn();
    const writesWhilePending = api.writes.length;
    api.release();
    const results = await Promise.all([first, second]);
    assert.equal(writesWhilePending, 1, "the second request waits for the first resource mutation");
    assert.equal(api.rulesFor(zoneId, kind).length, 1, "duplicate submissions reuse the managed rule");
    assert.equal(api.writes.filter(({ method }) => method === "POST").length, 1);
    assert.equal(results[0][stateKey][key].ruleId, results[1][stateKey][key].ruleId);
    assert.equal(results[1][stateKey][key].enabled, true);
  });

  test(`automation ${label} disable waits for an in-flight enable and becomes the final state`, async () => {
    const api = fixture();
    const first = api.service[method](zoneId, key, { enabled: true });
    await api.entered;
    let secondFinished = false;
    const second = api.service[method](zoneId, key, { enabled: false }).then((result) => {
      secondFinished = true;
      return result;
    });
    await nextTurn();
    const finishedBeforeRelease = secondFinished;
    api.release();
    const results = await Promise.all([first, second]);
    assert.equal(finishedBeforeRelease, false);
    assert.equal(results[0][stateKey][key].enabled, true);
    assert.equal(results[1][stateKey][key].enabled, false);
    const [rule] = api.rulesFor(zoneId, kind);
    assert.equal(kind === "pagerules" ? rule.status : rule.paused, kind === "pagerules" ? "disabled" : true);
  });

  test(`automation ${label} retry rereads a created rule after an unconfirmed write`, async () => {
    const api = fixture({ loseFirstConfirmation: true });
    const first = assert.rejects(api.service[method](zoneId, key, { enabled: true }), { statusCode: 502 });
    await api.entered;
    const second = api.service[method](zoneId, key, { enabled: true });
    await nextTurn();
    api.release();
    const [, result] = await Promise.all([first, second]);
    assert.equal(result[stateKey][key].enabled, true);
    assert.equal(api.rulesFor(zoneId, kind).length, 1);
    assert.equal(api.writes.filter(({ method }) => method === "POST").length, 1);
  });

  test(`automation ${label} mutations in another Zone proceed independently`, async () => {
    const api = fixture();
    const first = api.service[method](zoneId, key, { enabled: true });
    await api.entered;
    let otherFinished = false;
    const second = api.service[method](otherZoneId, key, { enabled: true }).then(() => { otherFinished = true; });
    await nextTurn();
    const finishedBeforeRelease = otherFinished;
    api.release();
    await Promise.all([first, second]);
    assert.equal(finishedBeforeRelease, true);
    assert.equal(api.rulesFor(zoneId, kind).length, 1);
    assert.equal(api.rulesFor(otherZoneId, kind).length, 1);
  });
}

test("different automation rule keys in the same Zone proceed independently", async () => {
  const api = fixture();
  const first = api.service.updateFirewallToggle(zoneId, "blockQueryParams", { enabled: true });
  await api.entered;
  let otherFinished = false;
  const second = api.service.updateFirewallToggle(zoneId, "blockNonGetTraffic", { enabled: true })
    .then(() => { otherFinished = true; });
  await nextTurn();
  const finishedBeforeRelease = otherFinished;
  api.release();
  await Promise.all([first, second]);
  assert.equal(finishedBeforeRelease, true);
  assert.equal(api.rulesFor(zoneId, "firewall/rules").length, 2);
});
