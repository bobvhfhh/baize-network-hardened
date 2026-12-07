import assert from "node:assert/strict";
import test from "node:test";

import { collectDnsForm, fillDnsFormFromRecord } from "../public/js/forms/dns-form.js";
import { state } from "../public/js/state.js";
import { renderDnsForm } from "../public/js/views/dns-form-view.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";

for (const type of ["SRV", "CAA", "HTTPS"]) {
  test(`editing a ${type} record cannot silently choose A when its type is unsupported`, async (t) => {
    const original = { ...state };
    t.after(() => Object.assign(state, original));
    const record = {
      id: "b".repeat(32), type, name: "service.example.test",
      content: "service-target.example.test", ttl: 300, priority: null,
    };
    fillDnsFormFromRecord(record);
    const html = renderDnsForm();
    const select = html.match(/<select name="type"[^>]*>([\s\S]*?)<\/select>/)?.[1] || "";
    const options = [...select.matchAll(/<option value="([^"]*)"([^>]*)>/g)];
    const selected = options.find(([, , attributes]) => /\bselected\b/.test(attributes)) || options[0];
    // A native single-select defaults to its first option; disabled options submit no value.
    const nativeValue = /\bdisabled\b/.test(selected[2]) ? null : selected[1];
    const fields = new Map(Object.entries({ ...state.dnsForm, type: nativeValue, comment: "comment only" }));
    for (const [key, value] of Object.entries({
      document: { querySelector: () => ({ fields }) },
      FormData: class { constructor(form) { this.fields = form.fields; } get(name) { return this.fields.get(name) ?? null; } },
    })) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
      t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
    }
    const writes = [];
    const service = new DnsRecordsService({ cloudflareClient: {
      async patch(path, body) { writes.push({ path, body }); return { result: { ...record, ...body } }; },
    } });

    await assert.rejects(
      service.updateRecord("a".repeat(32), record.id, collectDnsForm()),
      (error) => error.statusCode === 400
    );
    assert.deepEqual(writes, []);
    assert.match(html, /<select name="type" required>/);
  });
}
