import assert from "node:assert/strict";
import test from "node:test";

import { routeToZone, routeToZoneSection, updateRoute } from "../public/js/router.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";

const zone = { id: "a".repeat(32), name: "alpha.test" };

function setup(t, section = "dns") {
  const previousState = { ...state };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "location");
  t.after(() => {
    Object.assign(state, previousState);
    if (descriptor) Object.defineProperty(globalThis, "location", descriptor);
    else delete globalThis.location;
  });
  resetCloudflareAccountData();
  state.zones = [zone];
  Object.defineProperty(globalThis, "location", {
    configurable: true, writable: true, value: { hash: `#/zones/${zone.id}/${section}` },
  });
}

for (const section of ["constructor", "toString", "hasOwnProperty", "unknown"]) {
  test(`unknown zone URL section defaults to DNS: ${section}`, (t) => {
    setup(t, section);
    updateRoute();

    assert.equal(state.zoneSection, "dns");
    assert.equal(state.view, "zone");
    assert.equal(state.selectedZone.id, zone.id);
    assert.equal(state.zoneViewIdentity, `${zone.id}/dns`);
  });

  test(`unknown zone section cannot navigate or discard an active draft: ${section}`, (t) => {
    setup(t);
    updateRoute();
    state.dnsForm = { name: "pending.alpha.test" };
    const generation = state.zoneViewGeneration;
    routeToZoneSection(section);

    assert.equal(location.hash, `#/zones/${zone.id}/dns`);
    assert.equal(state.zoneViewGeneration, generation);
    assert.equal(state.dnsForm.name, "pending.alpha.test");
  });
}

test("opening a zone with an unknown section uses the DNS route", (t) => {
  setup(t);
  routeToZone(zone, "constructor");
  updateRoute();

  assert.equal(location.hash, `#/zones/${zone.id}/dns`);
  assert.equal(state.zoneSection, "dns");
});

test("valid zone section links retain their requested section", (t) => {
  setup(t);
  updateRoute();
  routeToZoneSection("analytics");
  updateRoute();

  assert.equal(location.hash, `#/zones/${zone.id}/analytics`);
  assert.equal(state.zoneSection, "analytics");
  assert.equal(state.zoneViewIdentity, `${zone.id}/analytics`);
});
