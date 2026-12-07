import assert from "node:assert/strict";
import test from "node:test";

import { AnalyticsController } from "../src/controllers/analytics-controller.js";
import { AnalyticsService } from "../src/services/cloudflare/analytics-service.js";

const zoneId = "a".repeat(32);

function fixture() {
  const requests = [];
  const service = new AnalyticsService({
    now: () => new Date("2026-12-07T12:00:00Z"),
    cloudflareClient: {
      async graphql(query, variables) {
        requests.push({ query, variables });
        return { viewer: { zones: [{ httpRequests1dGroups: [], firewallEventsAdaptiveGroups: [] }] } };
      },
    },
  });
  const controller = new AnalyticsController({ analyticsService: service });
  return {
    requests,
    async get(query) {
      const result = await controller.get({
        params: { zoneId },
        url: new URL(`https://panel.test/api/zones/${zoneId}/analytics?${query}`),
      });
      assert.equal(result.statusCode, 200);
      return result.body.analytics;
    },
  };
}

for (const query of [
  "startDate=2026-02-29&endDate=2026-03-02",
  "startDate=2026-04-30&endDate=2026-04-31",
  "startDate=2026-13-01&endDate=2026-12-07",
  "startDate=2026-12-01&endDate=invalid",
  "startDate=2026-12-01",
  "endDate=2026-12-07",
  "startDate=&endDate=2026-12-07",
  "startDate=2026-12-07&endDate=2026-12-01",
  "startDate=2026-01-01&endDate=2026-04-01",
]) {
  test(`invalid custom analytics range stops before querying Cloudflare: ${query}`, async () => {
    const panel = fixture();
    await assert.rejects(panel.get(query), (error) => error.statusCode === 400);
    assert.deepEqual(panel.requests, []);
  });
}

test("custom analytics ranges retain valid leap days and query both exact endpoints", async () => {
  const panel = fixture();
  const analytics = await panel.get("startDate=2024-02-28&endDate=2024-03-01");

  assert.deepEqual(analytics.range, { days: 3, startDate: "2024-02-28", endDate: "2024-03-01" });
  assert.deepEqual(analytics.trend.map(({ date }) => date), ["2024-02-28", "2024-02-29", "2024-03-01"]);
  assert.deepEqual(panel.requests.map(({ variables }) => variables), [
    { zoneTag: zoneId, dateStart: "2024-02-28", dateEnd: "2024-03-01" },
    { zoneTag: zoneId, datetimeStart: "2024-02-28T00:00:00Z", datetimeEnd: "2024-03-01T23:59:59Z" },
  ]);
});

test("analytics presets keep their default range when custom dates are absent", async () => {
  for (const query of ["days=7", "days=7&startDate=&endDate="]) {
    const panel = fixture();
    const analytics = await panel.get(query);
    assert.deepEqual(analytics.range, { days: 7, startDate: "2026-12-01", endDate: "2026-12-07" });
    assert.equal(analytics.trend.length, 7);
  }
});
