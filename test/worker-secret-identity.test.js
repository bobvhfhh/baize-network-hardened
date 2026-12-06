import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { createWorkersActions } from "../public/js/actions/workers-actions.js";
import { bindEvents } from "../public/js/events.js";
import { state } from "../public/js/state.js";
import { renderWorkersView } from "../public/js/views/workers-view.js";
import { WorkersController } from "../src/controllers/workers-controller.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountId = "1".repeat(32);
const scriptName = "hello-worker";
const scriptPath = `accounts/${accountId}/workers/scripts/${scriptName}`;
const NativeFormData = globalThis.FormData;

function createMock() {
  const requests = [];
  const secrets = new Map([["api_key", "lower value"], ["API_KEY", "upper value"]]);
  let bindings = [
    { name: "app_config", type: "plain_text", text: "lower config" },
    { name: "APP_CONFIG", type: "plain_text", text: "upper config" },
  ];
  const cloudflareClient = {
    async get(path) {
      if (path === "accounts") {
        return { result: [{ id: accountId }] };
      }

      if (path === `${scriptPath}/secrets`) {
        return { result: [...secrets.keys()].map((name) => ({ name, type: "secret_text" })) };
      }

      assert.equal(path, `${scriptPath}/settings`);
      return { result: { bindings } };
    },
    async put(path, body) {
      assert.equal(path, `${scriptPath}/secrets`);
      requests.push({ method: "PUT", path, body });
      secrets.set(body.name, body.text);
      bindings = [...bindings.filter((binding) => binding.name !== body.name), { name: body.name, type: body.type }];
      return { result: { name: body.name, type: body.type } };
    },
    async delete(path) {
      requests.push({ method: "DELETE", path });
      const name = path.slice(`${scriptPath}/secrets/`.length);
      assert.equal(secrets.delete(name), true);
      return { success: true };
    },
    async patchMultipart(path, formData) {
      assert.equal(path, `${scriptPath}/settings`);
      const body = JSON.parse(await formData.get("settings").text());
      requests.push({ method: "PATCH", path, body });
      const currentBindings = new Map(bindings.map((binding) => [binding.name, binding]));
      bindings = body.bindings.map((binding) => binding.type === "inherit" ? currentBindings.get(binding.name) : binding);
      return { result: { bindings } };
    },
  };
  const service = new WorkersService({ cloudflareClient });
  return {
    service, requests, secrets,
    addBinding(binding) { bindings.push(binding); },
    getBindings() { return bindings; },
  };
}

function replaceGlobal(t, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  t.after(() => {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      delete globalThis[name];
    }
  });
}

function setupBrowser(t, mock) {
  const originalState = { ...state };
  t.after(() => Object.assign(state, originalState));
  const app = { innerHTML: "" };
  const fields = new Map();
  const buttons = [];
  const form = { fields, addEventListener() {} };
  replaceGlobal(t, "document", {
    querySelector(selector) {
      return selector === "#app"
        ? app
        : ["#worker-secret-form", "#worker-binding-form"].includes(selector)
          ? form
          : null;
    },
    querySelectorAll(selector) {
      return selector === ".worker-secret-delete" ? buttons : [];
    },
  });
  replaceGlobal(t, "FormData", class extends NativeFormData {
    constructor(currentForm) { super(); this.fields = currentForm?.fields; }
    get(name) { return this.fields ? this.fields.get(name) ?? null : super.get(name); }
  });
  replaceGlobal(t, "window", { confirm: () => true });
  const controller = new WorkersController({ workersService: mock.service });
  const apiRequests = [];
  replaceGlobal(t, "fetch", async (path, options = {}) => {
    const url = new URL(path, "https://panel.test");
    apiRequests.push({ path: url.pathname, body: options.body ? JSON.parse(options.body) : null });
    const context = {
      url,
      params: { scriptName, secretName: url.pathname.split("/").at(-1) },
      request: Readable.from([Buffer.from(options.body || "")]),
    };
    const handler = options.method === "DELETE"
      ? controller.deleteSecret
      : url.pathname.endsWith("/settings")
        ? controller.updateSettings
        : controller.putSecret;
    const result = await handler(context);
    return Response.json(result.body, { status: result.statusCode });
  });
  Object.assign(state, {
    workersModal: "edit",
    workersActiveTab: "domain",
    workersActiveName: scriptName,
    workersAccountId: accountId,
    workersAccounts: [{ id: accountId }],
    workersActiveDetail: {
      worker: { name: scriptName },
      secrets: [{ name: "api_key" }, { name: "API_KEY" }],
      settings: {
        bindings: [
          { name: "app_config", type: "plain_text", text: "lower config" },
          { name: "APP_CONFIG", type: "plain_text", text: "upper config" },
        ],
      },
    },
    workersLoadingDetail: false,
  });
  const actions = createWorkersActions({ renderApp: renderWorkersView });
  renderWorkersView();
  return { app, fields, buttons, actions, apiRequests };
}

test("Worker Secret deletion keeps exact case when lowercase and uppercase names coexist", async () => {
  const { service, requests, secrets } = createMock();
  assert.deepEqual((await service.listSecrets(accountId, scriptName)).map((secret) => secret.name), [
    "api_key", "API_KEY",
  ]);

  await service.deleteSecret(accountId, scriptName, "api_key");
  assert.equal(requests[0].path, `${scriptPath}/secrets/api_key`);
  assert.deepEqual([...secrets.keys()], ["API_KEY"]);
  await service.deleteSecret(accountId, scriptName, "API_KEY");
  assert.equal(requests[1].path, `${scriptPath}/secrets/API_KEY`);
  assert.equal(secrets.size, 0);

  for (const name of [" api_key", "api_key ", "api/key"]) {
    await assert.rejects(service.deleteSecret(accountId, scriptName, name), (error) => error.statusCode === 400);
  }

  assert.equal(requests.length, 2);
});

test("clicking a lowercase Worker Secret removes only that exact backend secret and list row", async (t) => {
  const mock = createMock();
  const { app, buttons, actions } = setupBrowser(t, mock);
  for (const match of app.innerHTML.matchAll(/class="[^"]*worker-secret-delete"[^>]*data-secret-name="([^"]*)"/g)) {
    buttons.push({
      dataset: { secretName: match[1] },
      addEventListener(event, callback) {
        assert.equal(event, "click");
        this.click = callback;
      },
    });
  }
  assert.deepEqual(buttons.map((button) => button.dataset.secretName), ["api_key", "API_KEY"]);
  bindEvents(actions);
  await buttons[0].click();

  assert.equal(mock.requests[0].path, `${scriptPath}/secrets/api_key`);
  assert.deepEqual([...mock.secrets.keys()], ["API_KEY"]);
  assert.deepEqual(state.workersActiveDetail.secrets.map((secret) => secret.name), ["API_KEY"]);
  assert.doesNotMatch(app.innerHTML, /data-secret-name="api_key"/);
  assert.match(app.innerHTML, /data-secret-name="API_KEY"/);
});

test("Worker Secret and binding forms preserve names and edit only the matching case", async (t) => {
  const mock = createMock();
  const { app, fields, actions } = setupBrowser(t, mock);
  assert.match(app.innerHTML, /绑定名（区分大小写）/);
  assert.match(app.innerHTML, /名称（区分大小写）/);

  for (const name of ["api_key", "new_Secret"]) {
    fields.set("name", name);
    fields.set("value", " new secret value ");
    await actions.submitWorkerSecret({ preventDefault() {} });
    assert.equal(mock.requests.at(-1).body.name, name);
    assert.equal(mock.secrets.get(name), " new secret value ");
    assert.equal(mock.secrets.get("API_KEY"), "upper value");
  }
  assert.deepEqual(state.workersActiveDetail.secrets.map((secret) => secret.name), [
    "new_Secret", "api_key", "API_KEY",
  ]);

  fields.set("type", "plain_text");
  fields.set("name", "app_config");
  fields.set("value", "new lower config");
  await actions.submitWorkerBinding({ preventDefault() {} });
  assert.deepEqual(mock.requests.at(-1).body.bindings, [
    { name: "app_config", type: "plain_text", text: "new lower config" },
    { name: "APP_CONFIG", type: "inherit" },
    { name: "api_key", type: "inherit" },
    { name: "new_Secret", type: "inherit" },
  ]);
  assert.deepEqual(state.workersActiveDetail.settings.bindings, [
    { name: "app_config", type: "plain_text", text: "new lower config" },
    { name: "APP_CONFIG", type: "plain_text", text: "upper config" },
    { name: "api_key", type: "secret_text" },
    { name: "new_Secret", type: "secret_text" },
  ]);
});

test("Worker binding forms keep text whitespace and normalize only resource identifiers", async (t) => {
  const mock = createMock();
  const { fields, actions } = setupBrowser(t, mock);
  const text = " \t text value \t ";

  for (const type of ["plain_text", "secret_text"]) {
    fields.set("type", type);
    fields.set("name", "text_value");
    fields.set("value", text);
    await actions.submitWorkerBinding({ preventDefault() {} });
    assert.deepEqual(mock.requests.at(-1).body.bindings[0], {
      type, name: "text_value", text,
    });
    state.workersActiveDetail.settings.bindings = [];
  }

  for (const [type, field, value] of [
    ["kv_namespace", "namespace_id", "2".repeat(32)],
    ["d1", "id", "database-id"],
    ["r2_bucket", "bucket_name", "app-assets"],
    ["queue", "queue_name", "app-jobs"],
    ["service", "service", "other-worker"],
  ]) {
    fields.set("type", type);
    fields.set("name", "resource_id");
    fields.set("value", ` ${value} `);
    await actions.submitWorkerBinding({ preventDefault() {} });
    const binding = mock.requests.at(-1).body.bindings[0];
    assert.equal(binding.name, "resource_id");
    assert.equal(binding[field], value);
    state.workersActiveDetail.settings.bindings = [];
  }
});

test("adding a binding from an older tab preserves bindings added after that tab loaded", async (t) => {
  const mock = createMock();
  const { fields, actions, apiRequests } = setupBrowser(t, mock);
  mock.addBinding({ name: "OTHER_TAB", type: "json", json: '{"preserved":true}' });
  mock.addBinding({ name: "LATE_SECRET", type: "secret_text" });

  fields.set("type", "plain_text");
  fields.set("name", "app_config");
  fields.set("value", "updated from older tab");
  await actions.submitWorkerBinding({ preventDefault() {} });

  assert.deepEqual(apiRequests.at(-1).body.binding.name, "app_config");
  assert.equal(Object.hasOwn(apiRequests.at(-1).body, "bindings"), false);
  assert.deepEqual(mock.getBindings(), [
    { name: "app_config", type: "plain_text", text: "updated from older tab" },
    { name: "APP_CONFIG", type: "plain_text", text: "upper config" },
    { name: "OTHER_TAB", type: "json", json: '{"preserved":true}' },
    { name: "LATE_SECRET", type: "secret_text" },
  ]);
  assert.deepEqual(state.workersActiveDetail.settings.bindings, mock.getBindings());
});
