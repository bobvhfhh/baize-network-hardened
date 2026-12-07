import assert from "node:assert/strict";
import test from "node:test";

import { createAnalyticsActions } from "../public/js/actions/analytics-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";

function setup(t, startDate, endDate) {
  const previousState = { ...state };
  t.after(() => Object.assign(state, previousState));
  resetCloudflareAccountData();
  const analytics = { summary: { requests: 42 } };
  Object.assign(state, {
    activeCloudflareAccountId: "credential-a", csrfToken: "session-a",
    selectedZone: { id: "a".repeat(32) }, view: "zone", zoneSection: "analytics",
    analyticsRange: "7d", analytics,
  });
  const fields = { startDate, endDate };
  const requests = [];
  let renders = 0;
  for (const [key, value] of Object.entries({
    document: { querySelector: () => ({ fields }) },
    FormData: class { constructor(form) { this.fields = form.fields; } get(name) { return this.fields[name]; } },
    fetch: async (url) => { requests.push(new URL(url, "https://panel.test")); return Response.json({ analytics: { custom: true } }); },
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  const actions = createAnalyticsActions({ renderApp() { renders += 1; } });
  return { actions, requests, analytics, get renders() { return renders; } };
}

for (const [startDate, endDate] of [
  ["", ""],
  ["2026-02-01", ""],
  ["", "2026-02-28"],
  ["2026-02-29", "2026-03-01"],
  ["2026-02-01", "2026-02-30"],
  ["2026-13-01", "2026-12-01"],
  ["2026/02/01", "2026-02-28"],
]) {
  test(`custom analytics rejects invalid date endpoints: ${JSON.stringify([startDate, endDate])}`, async (t) => {
    const browser = setup(t, startDate, endDate);
    await browser.actions.submitAnalyticsRange({ preventDefault() {} });

    assert.equal(browser.requests.length, 0);
    assert.equal(state.analyticsRange, "7d");
    assert.equal(state.analytics, browser.analytics);
    assert.equal(state.loadingAnalytics, false);
    assert.match(state.analyticsError, /开始日期.*结束日期/);
    assert.ok(browser.renders > 0);
  });
}

test("custom analytics submits both valid leap-day endpoints", async (t) => {
  const browser = setup(t, "2024-02-29", "2024-03-01");
  await browser.actions.submitAnalyticsRange({ preventDefault() {} });

  assert.equal(browser.requests.length, 1);
  assert.equal(browser.requests[0].pathname, `/api/zones/${"a".repeat(32)}/analytics`);
  assert.equal(browser.requests[0].searchParams.get("startDate"), "2024-02-29");
  assert.equal(browser.requests[0].searchParams.get("endDate"), "2024-03-01");
  assert.equal(state.analyticsRange, "custom");
  assert.equal(state.analyticsError, "");
  assert.deepEqual(state.analytics, { custom: true });
});
