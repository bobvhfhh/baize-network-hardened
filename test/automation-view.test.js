import { test } from "node:test";
import assert from "node:assert/strict";

import { renderAutomationView } from "../public/js/views/automation-view.js";
import { state } from "../public/js/state.js";

test("automation view escapes Cloudflare zone names in page-rule text", () => {
  const originalDocument = globalThis.document;
  const app = { className: "", innerHTML: "" };
  const payload = '</p><img src=x onerror=alert(1)><p>';
  const escapedPayload = "&lt;/p&gt;&lt;img src=x onerror=alert(1)&gt;&lt;p&gt;";

  globalThis.document = {
    querySelector(selector) {
      assert.equal(selector, "#app");
      return app;
    },
  };
  Object.assign(state, {
    automationApplying: false,
    automationLoading: false,
    automationNotice: "",
    automationPendingKey: "",
    automationPreset: "",
    automationState: {
      pageRules: {
        cacheAllPages: { pattern: `${payload}/*` },
        cacheHtml: { pattern: `${payload}/*.html*` },
      },
      settings: {},
      zone: { id: "zone-id", name: payload },
    },
    automationZoneId: "zone-id",
    connected: true,
    loadingZones: false,
    mainSection: "automation",
    view: "domains",
    zones: [{ id: "zone-id", name: payload }],
  });

  try {
    renderAutomationView();
    assert.ok(app.innerHTML.includes(escapedPayload));
    assert.equal(app.innerHTML.includes('<img src=x onerror=alert(1)>'), false);
  } finally {
    globalThis.document = originalDocument;
  }
});
