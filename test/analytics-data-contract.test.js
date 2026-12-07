import assert from "node:assert/strict";
import test from "node:test";

import { AnalyticsService } from "../src/services/cloudflare/analytics-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";

const zoneId = "a".repeat(32);
const date = "2026-12-07";

function fixture(trafficZone, securityZone = { firewallEventsAdaptiveGroups: [] }) {
  return new AnalyticsService({
    now: () => new Date(`${date}T12:00:00Z`),
    cloudflareClient: new CloudflareClient({
      apiBaseUrl: "https://api.cloudflare.com/client/v4",
      apiToken: "synthetic-analytics-contract-token",
      authType: "api_token",
      async fetchImpl(url, options) {
        const { query } = JSON.parse(options.body);
        return Response.json({ data: { viewer: { zones: [query.includes("httpRequests1dGroups") ? trafficZone : securityZone] } } });
      },
    }),
  });
}

for (const groups of [undefined, null, {}, "invalid"]) {
  test(`analytics rejects a malformed daily group list: ${JSON.stringify(groups)}`, async () => {
    await assert.rejects(
      fixture({ httpRequests1dGroups: groups }).getZoneAnalytics(zoneId, { days: 1 }),
      (error) => error.statusCode === 502
    );
  });
}

for (const [name, group] of [
  ["null group", null],
  ["missing group date", { sum: { requests: 5 } }],
  ["null country", { dimensions: { date }, sum: { requests: 5, countryMap: [null] } }],
  ["null status", { dimensions: { date }, sum: { requests: 5, responseStatusMap: [null] } }],
  ["null content type", { dimensions: { date }, sum: { requests: 5, contentTypeMap: [null] } }],
]) {
  test(`analytics reports an upstream data error for ${name}`, async () => {
    await assert.rejects(
      fixture({ httpRequests1dGroups: [group] }).getZoneAnalytics(zoneId, { days: 1 }),
      (error) => error.statusCode === 502
    );
  });
}

for (const groups of [undefined, null, {}, [null]]) {
  test(`malformed security groups produce a warning while retaining traffic: ${JSON.stringify(groups)}`, async () => {
    const analytics = await fixture({
      httpRequests1dGroups: [{ dimensions: { date }, sum: { requests: 5 } }],
    }, { firewallEventsAdaptiveGroups: groups }).getZoneAnalytics(zoneId, { days: 1 });

    assert.equal(analytics.totals.requests, 5);
    assert.deepEqual(analytics.securityEvents, []);
    assert.equal(analytics.warnings.length, 1);
    assert.match(analytics.warnings[0], /格式异常/);
  });
}

test("empty Cloudflare analytics arrays still return an empty daily trend without warnings", async () => {
  const analytics = await fixture({ httpRequests1dGroups: [] }).getZoneAnalytics(zoneId, { days: 1 });
  assert.equal(analytics.totals.requests, 0);
  assert.deepEqual(analytics.trend.map(({ date, requests }) => [date, requests]), [["2026-12-07", 0]]);
  assert.deepEqual(analytics.securityEvents, []);
  assert.deepEqual(analytics.warnings, []);
});
