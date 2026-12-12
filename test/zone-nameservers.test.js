import assert from "node:assert/strict";
import test from "node:test";
import { ZonesService } from "../src/services/cloudflare/zones-service.js";
import { createDomainActions } from "../public/js/actions/domain-actions.js";
import { createNameserverActions } from "../public/js/actions/nameserver-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";
import { renderNameserverDialog } from "../public/js/views/nameserver-view.js";

const zone = { id: "a".repeat(32), name: "new.test", status: "pending", nameServers: ["one.ns.test", "two.ns.test", "three.ns.test"], originalNameServers: ["old.ns.test"] };
function setup(t) {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  resetCloudflareAccountData();
  Object.assign(state, { csrfToken: "session", activeCloudflareAccountId: "account-a", connected: true, sessionAuthenticated: true, loadingZones: false });
  const requests = [], copied = [];
  for (const [key, value] of Object.entries({
    document: { querySelector: () => ({ value: "new.test", focus() {} }) },
    location: { hash: "", pathname: "/" }, history: { replaceState() {} },
    navigator: { clipboard: { async writeText(value) { copied.push(value); } } },
    fetch: (path, options) => new Promise((resolve, reject) => requests.push({ path, options, reply: (body, status = 200) => resolve(Response.json(body, { status })), reject })),
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  const ns = createNameserverActions({ renderApp() {} });
  const domains = createDomainActions({ renderApp() {}, showNotice() {}, loadZoneSectionData() {}, onZoneCreated: ns.openNameservers });
  return { ns, domains, requests, copied };
}

test("zone details validate the returned identity before exposing nameservers", async () => {
  const service = new ZonesService({ cloudflareClient: { async get(path) { assert.equal(path, `zones/${zone.id}`); return { result: { id: "b".repeat(32), name: "other.test" } }; } } });
  await assert.rejects(() => service.getZone(zone.id), (error) => error.statusCode === 502);
});

test("created zone nameservers survive a failed list refresh", async (t) => {
  const { domains, requests } = setup(t);
  const pending = domains.addDomain({ preventDefault() {} });
  requests[0].reply({ zone });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.nameserverZone?.name, "new.test");
  requests[1].reply({ error: "list unavailable" }, 503);
  await pending;
  assert.deepEqual(state.nameserverZone.nameServers, zone.nameServers);
  assert.match(renderNameserverDialog(), /three\.ns\.test/);
  assert.equal(state.nameserverZone.status, "pending");
});

test("nameservers copy individually, comma separated and one per line with feedback", async (t) => {
  const { ns, copied } = setup(t);
  ns.openNameservers(zone);
  await ns.copyNameservers("0");
  await ns.copyNameservers("comma");
  await ns.copyNameservers("lines");
  assert.deepEqual(copied, ["one.ns.test", "one.ns.test, two.ns.test, three.ns.test", "one.ns.test\ntwo.ns.test\nthree.ns.test"]);
  assert.match(state.nameserverNotice, /已复制/);
  navigator.clipboard.writeText = async () => { throw new Error("denied"); };
  await ns.copyNameservers("comma");
  assert.match(state.nameserverNotice, /手动/);
  assert.match(renderNameserverDialog(), /one\.ns\.test/);
});

test("empty nameservers can reload and old closed or old account responses are ignored", async (t) => {
  const { ns, requests } = setup(t);
  ns.openNameservers({ ...zone, nameServers: [] });
  assert.match(renderNameserverDialog(), /暂未返回/);
  const pending = ns.refreshNameservers();
  ns.closeNameservers();
  ns.openNameservers({ ...zone, id: "b".repeat(32), name: "second.test" });
  requests[0].reply({ zone });
  await pending;
  assert.equal(state.nameserverZone.name, "second.test");
  const old = ns.refreshNameservers();
  resetCloudflareAccountData();
  state.activeCloudflareAccountId = "account-b";
  requests[1].reply({ zone });
  await old;
  assert.equal(state.nameserverZone, null);
});

test("failed nameserver refresh keeps the created zone and exposes retry feedback", async (t) => {
  const { ns, requests } = setup(t);
  ns.openNameservers(zone);
  const pending = ns.refreshNameservers();
  requests[0].reply({ error: "temporary failure" }, 503);
  await pending;
  assert.equal(state.nameserverLoading, false);
  assert.deepEqual(state.nameserverZone.nameServers, zone.nameServers);
  assert.match(renderNameserverDialog(), /temporary failure/);
  assert.equal(state.nameserverZone.status, "pending");
});

test("closing nameservers restores the matching opener after the page recreates both entry types", async (t) => {
  const { requests } = setup(t);
  state.zones = [zone];
  for (const source of ["zoneNameservers", "providerNameservers"]) {
    const focused = [];
    const opener = { dataset: { [source]: zone.id } };
    let rendered = [];
    document.querySelectorAll = (selector) => rendered.filter((item) =>
      (selector.includes("[data-zone-nameservers]") && item.dataset.zoneNameservers) ||
      (selector.includes("[data-provider-nameservers]") && item.dataset.providerNameservers));
    const ns = createNameserverActions({ renderApp() {
      rendered = ["zoneNameservers", "providerNameservers"].map((key) => ({
        dataset: { [key]: zone.id }, focus() { focused.push(key); },
      }));
    } });
    ns.openNameservers(zone.id, opener);
    const pending = ns.refreshNameservers();
    ns.closeNameservers();
    assert.deepEqual(focused, [source]);
    assert.equal(state.nameserverZone, null);
    requests.at(-1).reply({ zone });
    await pending;
    assert.equal(state.nameserverZone, null);
  }
});
