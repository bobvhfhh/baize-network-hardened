import assert from "node:assert/strict";
import test from "node:test";

import { createDeveloperResourcesActions } from "../public/js/actions/developer-resources-actions.js";
import { bindEvents } from "../public/js/events.js";
import { state } from "../public/js/state.js";
import { escapeHtml } from "../public/js/utils.js";
import { renderDeveloperResourcesView } from "../public/js/views/developer-resources-view.js";

const accountId = "1".repeat(32);
const namespaceId = "2".repeat(32);
const controlKeys = [
  ...Array.from({ length: 32 }, (_, code) => `a${String.fromCharCode(code)}b`),
  "a\r\nb",
];
const ordinaryKeys = [" name ", "/name", "a%0Ab", 'a&b\'"<', "🔑/é", '"a\\nb"'];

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

function decodeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#039;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function readFormFields(html) {
  const fields = new Map();
  const form = html.match(/<form[^>]*id="kv-value-form"[^>]*>([\s\S]*?)<\/form>/)?.[1] || "";

  for (const match of form.matchAll(/<input\b([^>]*)>/g)) {
    const name = match[1].match(/\bname="([^"]*)"/)?.[1];
    const value = match[1].match(/\bvalue="([^"]*)"/)?.[1] || "";

    if (name) {
      fields.set(name, decodeHtml(value));
    }
  }

  fields.set("value", decodeHtml(form.match(/<textarea name="value">([\s\S]*?)<\/textarea>/)?.[1] || ""));
  return fields;
}

function setupView(t) {
  const originalState = { ...state };
  t.after(() => Object.assign(state, originalState));
  const app = { innerHTML: "" };
  const buttons = new Map();
  const formOverrides = new Map();
  const document = {
    querySelector(selector) {
      if (selector === "#app") {
        return app;
      }

      if (selector === "#kv-value-form" && app.innerHTML.includes('id="kv-value-form"')) {
        return { fields: readFormFields(app.innerHTML), addEventListener() {} };
      }

      return null;
    },
    querySelectorAll(selector) {
      return buttons.get(selector) || [];
    },
  };
  replaceGlobal(t, "document", document);
  replaceGlobal(t, "FormData", class {
    constructor(form) {
      this.fields = new Map([...form.fields, ...formOverrides]);
    }

    get(name) {
      return this.fields.get(name) ?? null;
    }
  });
  Object.assign(state, {
    mainSection: "kv",
    developerResourceActiveId: namespaceId,
    developerResourceAccountId: accountId,
    developerResourceAccounts: [{ id: accountId }],
    developerResourceDetail: { extras: { keys: [] } },
    developerResourceDetailLoading: false,
    developerResourceKvKey: "",
    developerResourceKvValue: "",
  });
  return { app, buttons, formOverrides };
}

function listButtons(html, className, dataName, datasetName) {
  const pattern = new RegExp(`<button class="[^"]*\\b${className}\\b[^"]*"[^>]*data-${dataName}="([^"]*)"`, "g");

  return [...html.matchAll(pattern)].map((match) => ({
    dataset: { [datasetName]: decodeHtml(match[1]) },
    addEventListener(event, callback) {
      assert.equal(event, "click");
      this.click = callback;
    },
  }));
}

test("R2 and KV list clicks preserve control characters and decode literal percent escapes once", (t) => {
  const { app, buttons } = setupView(t);
  const keys = [...controlKeys, ...ordinaryKeys];
  const calls = [];
  const actions = {
    deleteR2Object(key) { calls.push(["r2 delete", key]); },
    readKvValue(key) { calls.push(["kv read", key]); },
    deleteKvValue(key) { calls.push(["kv delete", key]); },
  };

  state.mainSection = "r2";
  state.developerResourceDetail = { extras: { objects: keys.map((key) => ({ key })) } };
  renderDeveloperResourcesView();
  buttons.set(".r2-object-delete", listButtons(app.innerHTML, "r2-object-delete", "object-key", "objectKey"));

  for (const key of controlKeys) {
    assert.ok(app.innerHTML.includes(`<span>${escapeHtml(JSON.stringify(key))}</span>`));
  }

  bindEvents(actions);
  buttons.get(".r2-object-delete").forEach((button) => button.click());
  assert.deepEqual(calls.splice(0), keys.map((key) => ["r2 delete", key]));
  buttons.clear();

  state.mainSection = "kv";
  state.developerResourceDetail = { extras: { keys: keys.map((name) => ({ name })) } };
  renderDeveloperResourcesView();
  buttons.set(".kv-key-read", listButtons(app.innerHTML, "kv-key-read", "kv-key", "kvKey"));
  buttons.set(".kv-key-delete", listButtons(app.innerHTML, "kv-key-delete", "kv-key", "kvKey"));

  for (const key of controlKeys) {
    assert.ok(app.innerHTML.includes(`<span>${escapeHtml(JSON.stringify(key))}</span>`));
  }

  bindEvents(actions);
  buttons.get(".kv-key-read").forEach((button) => button.click());
  buttons.get(".kv-key-delete").forEach((button) => button.click());
  assert.deepEqual(calls, [
    ...keys.map((key) => ["kv read", key]),
    ...keys.map((key) => ["kv delete", key]),
  ]);
});

test("reading and saving KV keeps exact keys and labels control-character keys as JSON strings", async (t) => {
  const { app } = setupView(t);
  const requests = [];
  replaceGlobal(t, "fetch", async (url, options = {}) => {
    requests.push({ url, options });
    const payload = String(url).includes("/detail")
      ? { resource: { extras: { keys: [] } } }
      : options.method === "PUT"
        ? { result: {} }
        : { value: { value: "saved payload" } };
    return Response.json(payload);
  });
  const actions = createDeveloperResourcesActions({ renderApp: renderDeveloperResourcesView });

  for (const key of [...controlKeys, ...ordinaryKeys]) {
    await actions.readKvValue(key);
    assert.equal(new URL(requests.at(-1).url, "https://panel.test").searchParams.get("key"), key);
    const fields = readFormFields(app.innerHTML);

    if (controlKeys.includes(key)) {
      assert.ok(app.innerHTML.includes("Key（JSON 字符串）"));
      assert.equal(fields.get("keyEncoding"), "json");
      assert.equal(fields.get("key"), JSON.stringify(key));
      assert.doesNotMatch(fields.get("key"), /[\u0000-\u001f]/);
    } else {
      assert.equal(fields.has("keyEncoding"), false);
      assert.equal(fields.get("key"), key);
    }

    const requestIndex = requests.length;
    await actions.submitKvValue({ preventDefault() {} });
    const request = requests[requestIndex];
    assert.equal(request.options.method, "PUT");
    assert.deepEqual(JSON.parse(request.options.body), {
      accountId,
      key,
      value: "saved payload",
    });
  }
});

test("KV JSON key editing accepts a new exact key and rejects invalid JSON before any request", async (t) => {
  const { app, formOverrides } = setupView(t);
  state.developerResourceKvKey = "selected\nkey";
  renderDeveloperResourcesView();
  const requests = [];
  replaceGlobal(t, "fetch", async (url, options = {}) => {
    requests.push({ url, options });
    return Response.json(String(url).includes("/detail")
      ? { resource: { extras: { keys: [] } } }
      : { result: {} });
  });
  const actions = createDeveloperResourcesActions({ renderApp: renderDeveloperResourcesView });

  for (const invalid of ['"unterminated', "key", "42", "null", '["key"]', '{"key":"value"}']) {
    formOverrides.set("key", invalid);
    await actions.submitKvValue({ preventDefault() {} });
    assert.equal(requests.length, 0);
    assert.match(state.developerResourceDetailNotice, /Key JSON.*字符串/);
  }

  for (const key of ["new\r\0key", " ordinary edited key "]) {
    formOverrides.set("key", JSON.stringify(key));
    formOverrides.set("value", "edited payload");
    const requestIndex = requests.length;
    await actions.submitKvValue({ preventDefault() {} });
    assert.equal(JSON.parse(requests[requestIndex].options.body).key, key);
    assert.equal(state.developerResourceKvKey, key);
    assert.equal(state.developerResourceKvValue, "edited payload");
    formOverrides.clear();
    const fields = readFormFields(app.innerHTML);
    assert.equal(fields.get("key"), key.includes("\r") ? JSON.stringify(key) : key);
    assert.equal(fields.get("keyEncoding"), key.includes("\r") ? "json" : undefined);
    assert.equal(fields.get("value"), "edited payload");
    const nextRequestIndex = requests.length;
    await actions.submitKvValue({ preventDefault() {} });
    assert.equal(JSON.parse(requests[nextRequestIndex].options.body).key, key);
  }
});
