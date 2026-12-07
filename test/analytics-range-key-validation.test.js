import assert from "node:assert/strict";
import test from "node:test";

import { createAnalyticsActions } from "../public/js/actions/analytics-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";
import { renderAnalyticsSettingsView } from "../public/js/views/zone/analytics-view.js";

for (const range of ["constructor", "toString", "__proto__", "hasOwnProperty", "unknown"]) {
  test(`unknown analytics range uses the seven-day preset: ${range}`, async (t) => {
    const original = { ...state };
    const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    t.after(() => {
      Object.assign(state, original);
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    });
    resetCloudflareAccountData();
    Object.assign(state, {
      activeCloudflareAccountId: "credential-a", csrfToken: "session-a",
      selectedZone: { id: "a".repeat(32), name: "alpha.test" },
      view: "zone", zoneSection: "analytics",
    });
    const requests = [];
    globalThis.fetch = async (url) => {
      requests.push(new URL(url, "https://panel.test"));
      return Response.json({ analytics: { trend: [] } });
    };
    const actions = createAnalyticsActions({ renderApp() {} });

    await actions.changeAnalyticsRange(range);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get("days"), "7");
    assert.equal(state.analyticsRange, "7d");
    assert.match(renderAnalyticsSettingsView(), /最近 7 天/);
    state.analyticsRange = range;
    assert.match(renderAnalyticsSettingsView(), /当前域名: alpha\.test - 最近 7 天/);
  });
}
