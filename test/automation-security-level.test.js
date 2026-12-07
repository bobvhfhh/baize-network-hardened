import assert from "node:assert/strict";
import test from "node:test";

import { createAutomationActions } from "../public/js/actions/automation-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";

const zoneId = "a".repeat(32);
const toggle = (checked) => ({ currentTarget: { checked } });

function fixture(t, securityLevel) {
  const previousState = { ...state };
  const previousFetch = globalThis.fetch;
  t.after(() => { Object.assign(state, previousState); globalThis.fetch = previousFetch; });
  resetCloudflareAccountData();
  Object.assign(state, {
    mainSection: "automation", view: "domains", csrfToken: "synthetic-session",
    activeCloudflareAccountId: "credential-a", automationZoneId: zoneId,
    zones: [{ id: zoneId, name: "alpha.test" }],
  });
  const settings = { securityLevel: { value: securityLevel }, browserCheck: { value: true } };
  const writes = [];
  let failNextWrite = false;
  let failNextRead = false;
  globalThis.fetch = async (url, options = {}) => {
    assert.equal(new URL(url, "https://panel.test").pathname, `/api/zones/${zoneId}/automation`);
    if (!options.method && failNextRead) {
      failNextRead = false;
      return Response.json({ error: "read unavailable" }, { status: 503 });
    }
    if (options.method === "PATCH") {
      const body = JSON.parse(options.body);
      writes.push(body);
      if (failNextWrite) {
        failNextWrite = false;
        return Response.json({ error: "setting unavailable" }, { status: 503 });
      }
      for (const [key, value] of Object.entries(body)) settings[key] = { value };
    }
    return Response.json({ automation: { settings, zone: { id: zoneId, name: "alpha.test" } } });
  };
  return {
    actions: createAutomationActions({ renderApp() {} }), writes,
    failNextWrite() { failNextWrite = true; },
    failNextRead() { failNextRead = true; },
  };
}

for (const level of ["off", "essentially_off", "low", "medium", "high"]) {
  test(`turning off under-attack mode restores the previous ${level} security level`, async (t) => {
    const panel = fixture(t, level);
    await panel.actions.loadAutomationState();
    await panel.actions.toggleUnderAttackMode(toggle(true));
    assert.equal(state.automationState.settings.securityLevel.value, "under_attack");
    await panel.actions.toggleUnderAttackMode(toggle(false));

    assert.deepEqual(panel.writes, [{ securityLevel: "under_attack" }, { securityLevel: level }]);
    assert.equal(state.automationState.settings.securityLevel.value, level);
  });
}

test("under-attack restore survives another setting save and a same-zone refresh", async (t) => {
  const panel = fixture(t, "low");
  await panel.actions.loadAutomationState();
  await panel.actions.toggleUnderAttackMode(toggle(true));
  await panel.actions.updateAutomationSetting({
    currentTarget: { type: "checkbox", checked: false, dataset: { automationSetting: "browserCheck" } },
  });
  await panel.actions.loadAutomationState();
  await panel.actions.toggleUnderAttackMode(toggle(false));

  assert.deepEqual(panel.writes, [
    { securityLevel: "under_attack" }, { browserCheck: false }, { securityLevel: "low" },
  ]);
  assert.equal(state.automationState.settings.securityLevel.value, "low");
});

test("selecting under-attack mode from the security dropdown also preserves its previous level", async (t) => {
  const panel = fixture(t, "medium");
  await panel.actions.loadAutomationState();
  await panel.actions.updateAutomationSecurityLevel({
    currentTarget: { value: "under_attack", dataset: { automationSetting: "securityLevel" } },
  });
  await panel.actions.toggleUnderAttackMode(toggle(false));

  assert.deepEqual(panel.writes, [{ securityLevel: "under_attack" }, { securityLevel: "medium" }]);
});

test("a failed under-attack disable keeps the previous level for retry", async (t) => {
  const panel = fixture(t, "low");
  await panel.actions.loadAutomationState();
  await panel.actions.toggleUnderAttackMode(toggle(true));
  panel.failNextWrite();
  await panel.actions.toggleUnderAttackMode(toggle(false));
  assert.equal(state.automationState.settings.securityLevel.value, "under_attack");
  assert.equal(state.automationNotice, "setting unavailable");
  await panel.actions.toggleUnderAttackMode(toggle(false));

  assert.deepEqual(panel.writes.at(-1), { securityLevel: "low" });
  assert.equal(state.automationState.settings.securityLevel.value, "low");
});

test("a failed refresh retains the previous security level for the next successful read", async (t) => {
  const panel = fixture(t, "low");
  await panel.actions.loadAutomationState();
  await panel.actions.toggleUnderAttackMode(toggle(true));
  panel.failNextRead();
  await panel.actions.loadAutomationState();
  assert.equal(state.automationState, null);
  assert.equal(state.automationNotice, "read unavailable");
  await panel.actions.loadAutomationState();
  await panel.actions.toggleUnderAttackMode(toggle(false));

  assert.deepEqual(panel.writes.at(-1), { securityLevel: "low" });
});

test("a different credential cannot reuse a prior account's remembered security level", async (t) => {
  const panel = fixture(t, "low");
  await panel.actions.loadAutomationState();
  await panel.actions.toggleUnderAttackMode(toggle(true));
  resetCloudflareAccountData();
  Object.assign(state, {
    mainSection: "automation", view: "domains", csrfToken: "synthetic-session-b",
    activeCloudflareAccountId: "credential-b", automationZoneId: zoneId,
    zones: [{ id: zoneId, name: "alpha.test" }],
  });
  await panel.actions.loadAutomationState();
  await panel.actions.toggleUnderAttackMode(toggle(false));

  assert.deepEqual(panel.writes.at(-1), { securityLevel: "high" });
});
