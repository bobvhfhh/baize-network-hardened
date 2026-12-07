import assert from "node:assert/strict";
import test from "node:test";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { resetCloudflareAccountData, state } from "../public/js/state.js";

function setup(t) {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  resetCloudflareAccountData();
  Object.assign(state, {
    view: "domains", mainSection: "templates", activeCloudflareAccountId: "account-a",
    csrfToken: "session-a", workerTemplates: [], workerTemplateNotice: "", selectingCloudflareAccount: false,
  });
  const requests = [];
  for (const [key, value] of Object.entries({
    window: { prompt: () => "new-worker" },
    fetch(url, options) {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      requests.push({ url, options, resolve });
      return promise;
    },
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  let renders = 0;
  return { requests, actions: createDeveloperResourcesActions({ renderApp() { renders += 1; } }),
    renders: () => renders };
}

for (const outcome of ["success", "failure"]) {
  test("a template Worker " + outcome + " cannot overwrite a new account's notice", async (t) => {
    const browser = setup(t);
    const creating = browser.actions.createWorkerFromTemplate("hello-world");
    resetCloudflareAccountData();
    Object.assign(state, { mainSection: "templates", activeCloudflareAccountId: "account-b", workerTemplateNotice: "current account" });
    const renders = browser.renders();
    browser.requests[0].resolve(outcome === "success"
      ? Response.json({ worker: { worker: { name: "new-worker" } } })
      : Response.json({ error: "old account failed" }, { status: 503 }));
    await creating;
    assert.equal(state.workerTemplateNotice, "current account");
    assert.equal(browser.renders(), renders);
  });
}

test("duplicate template creation retains one pending request until it finishes", async (t) => {
  const browser = setup(t);
  const first = browser.actions.createWorkerFromTemplate("hello-world");
  const duplicate = browser.actions.createWorkerFromTemplate("hello-world");
  const requestCount = browser.requests.length;
  for (const request of browser.requests) request.resolve(Response.json({ worker: {} }));
  await Promise.all([first, duplicate]);
  assert.equal(requestCount, 1);
  assert.match(state.workerTemplateNotice, /已创建/);
  const next = browser.actions.createWorkerFromTemplate("hello-world");
  assert.equal(browser.requests.length, 2);
  browser.requests[1].resolve(Response.json({ worker: {} }));
  await next;
});

test("template creation refuses actions while the Cloudflare account is switching", async (t) => {
  const browser = setup(t);
  state.selectingCloudflareAccount = true;
  const creating = browser.actions.createWorkerFromTemplate("hello-world");
  for (const request of browser.requests) request.resolve(Response.json({ worker: {} }));
  await creating;
  assert.equal(browser.requests.length, 0);
});

test("leaving and reentering templates invalidates the earlier creation result", async (t) => {
  const browser = setup(t);
  const creating = browser.actions.createWorkerFromTemplate("hello-world");
  state.zoneViewGeneration += 2;
  state.workerTemplateNotice = "reopened templates";
  const renders = browser.renders();
  browser.requests[0].resolve(Response.json({ worker: {} }));
  await creating;
  assert.equal(state.workerTemplateNotice, "reopened templates");
  assert.equal(browser.renders(), renders);
});
