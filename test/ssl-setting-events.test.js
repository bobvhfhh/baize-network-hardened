import assert from "node:assert/strict";
import test from "node:test";

import { bindEvents } from "../public/js/events.js";

function createControl({ tagName, type, key, value, checked = false }) {
  const listeners = new Map();
  return {
    tagName,
    type,
    value,
    checked,
    dataset: { sslSetting: key },
    addEventListener(event, listener) {
      listeners.set(event, listener);
    },
    trigger(event) {
      listeners.get(event)?.();
    },
  };
}

function installDocument(t, controls) {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: {
      querySelector() {
        return null;
      },
      querySelectorAll(selector) {
        return selector === "[data-ssl-setting]" ? controls : [];
      },
    },
  });
  t.after(() => {
    if (originalDocument) {
      Object.defineProperty(globalThis, "document", originalDocument);
    } else {
      delete globalThis.document;
    }
  });
}

test("SSL mode cards update the setting when clicked", (t) => {
  const modeCard = createControl({ tagName: "BUTTON", type: "button", key: "ssl", value: "full" });
  installDocument(t, [modeCard]);
  const updates = [];

  bindEvents({
    updateSslSetting(key, value) {
      updates.push([key, value]);
    },
  });
  modeCard.trigger("click");

  assert.deepEqual(updates, [["ssl", "full"]]);
});

test("SSL native controls update the setting when changed", (t) => {
  const tlsVersion = createControl({
    tagName: "SELECT",
    type: "select-one",
    key: "minTlsVersion",
    value: "1.3",
  });
  const tls13 = createControl({
    tagName: "INPUT",
    type: "checkbox",
    key: "tls13",
    value: "on",
    checked: true,
  });
  installDocument(t, [tlsVersion, tls13]);
  const updates = [];

  bindEvents({
    updateSslSetting(key, value) {
      updates.push([key, value]);
    },
  });
  tlsVersion.trigger("change");
  tls13.trigger("change");

  assert.deepEqual(updates, [
    ["minTlsVersion", "1.3"],
    ["tls13", true],
  ]);
});
