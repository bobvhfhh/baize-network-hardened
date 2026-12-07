import assert from "node:assert/strict";
import test from "node:test";

import { ttlOptions } from "../public/js/constants.js";
import { parseDnsBulkText } from "../public/js/actions/dns-actions.js";
import { collectDnsForm, fillDnsFormFromRecord } from "../public/js/forms/dns-form.js";
import { resetDnsForm, state } from "../public/js/state.js";
import { renderDnsForm } from "../public/js/views/dns-form-view.js";
import { DnsRecordsService } from "../src/services/cloudflare/dns-records-service.js";

const zoneId = "1".repeat(32);
const recordId = "2".repeat(32);

function currentRecord(ttl) {
  return { id: recordId, type: "A", name: "www.example.test", content: "192.0.2.123", ttl,
    priority: null, proxied: false, comment: "before" };
}

function setup(t) {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  const fields = new Map();
  for (const [name, value] of Object.entries({
    document: { querySelector: () => ({ fields }) },
    FormData: class { constructor(form) { this.fields = form.fields; } get(key) { return this.fields.get(key) ?? null; } },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  return fields;
}

function renderedOptions() {
  const select = renderDnsForm().match(/<select name="ttl"[^>]*>([\s\S]*?)<\/select>/)?.[1] || "";
  return [...select.matchAll(/<option value="([^"]*)"([^>]*)>([\s\S]*?)<\/option>/g)]
    .map(([, value, attributes]) => ({ value, selected: /\bselected\b/.test(attributes), disabled: /\bdisabled\b/.test(attributes) }));
}

for (const ttl of [30, 59, 61, 900, 7200, 86399]) {
  test(`editing only a DNS comment preserves non-preset TTL ${ttl} through the generated form and service`, async (t) => {
    const fields = setup(t);
    const record = currentRecord(ttl);
    fillDnsFormFromRecord(record);
    const options = renderedOptions();
    // A native single-select chooses its first option when none is selected.
    const nativeValue = options.find((option) => option.selected)?.value ?? options[0].value;
    assert.equal(Number(nativeValue), ttl);
    assert.equal(options.filter((option) => Number(option.value) === ttl).length, 1);
    for (const [name, value] of Object.entries({ ...state.dnsForm, ttl: nativeValue, comment: "comment only" })) {
      fields.set(name, value);
    }
    fields.delete("proxied");
    const input = collectDnsForm();
    const writes = [];
    const service = new DnsRecordsService({ cloudflareClient: {
      async patch(path, body) { writes.push({ path, body }); return { result: { ...record, ...body } }; },
    } });
    await service.updateRecord(zoneId, recordId, input);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body.ttl, ttl);
    assert.equal(writes[0].body.comment, "comment only");
    assert.equal(writes[0].body.content, record.content);
  });
}

test("preset DNS TTL values keep one selected option each", (t) => {
  setup(t);
  for (const [value] of ttlOptions) {
    fillDnsFormFromRecord(currentRecord(Number(value)));
    const options = renderedOptions();
    assert.equal(options.length, ttlOptions.length);
    assert.deepEqual(options.filter((option) => option.selected).map((option) => option.value), [value]);
  }
});

test("out-of-contract loaded TTL values do not become selectable custom values", async (t) => {
  const fields = setup(t);
  let writes = 0;
  const service = new DnsRecordsService({ cloudflareClient: {
    async patch() { writes += 1; throw new Error("invalid TTL reached upstream"); },
  } });
  for (const ttl of [-1, 0, 29, 86401, 900.5, "invalid", "<invalid>", null, undefined, false]) {
    fillDnsFormFromRecord(currentRecord(ttl));
    const options = renderedOptions();
    assert.equal(options.length, ttlOptions.length + 1, String(ttl));
    assert.deepEqual(options.filter((option) => option.selected), [{ value: "", selected: true, disabled: true }]);
    fields.clear();
    for (const [name, value] of Object.entries(state.dnsForm)) fields.set(name, value);
    fields.delete("ttl"); // A disabled selected option contributes no successful form value.
    const collected = collectDnsForm().ttl;
    assert.ok(!Number.isInteger(collected) || (collected !== 1 && (collected < 30 || collected > 86400)));
    await assert.rejects(service.updateRecord(zoneId, recordId, { ...currentRecord(ttl), ttl: collected }),
      (error) => error.statusCode === 400, String(ttl));
  }
  assert.equal(writes, 0);
});

test("bulk DNS input accepts Enterprise TTLs without lowering the absolute minimum", () => {
  const records = parseDnsBulkText("A @ 192.0.2.123 30\nA www 192.0.2.124 59");
  assert.deepEqual(records.map(({ ttl }) => ttl), [30, 59]);
  assert.throws(() => parseDnsBulkText("A @ 192.0.2.123 29"), /TTL/);
});

test("rendering custom TTLs keeps the shared choices and later record forms unchanged", (t) => {
  setup(t);
  const before = ttlOptions.map((option) => [...option]);
  for (const ttl of [900, 7200, 900]) {
    fillDnsFormFromRecord(currentRecord(ttl));
    assert.equal(renderedOptions().length, ttlOptions.length + 1);
  }
  assert.deepEqual(ttlOptions, before);
  resetDnsForm();
  const options = renderedOptions();
  assert.equal(options.length, ttlOptions.length);
  assert.deepEqual(options.filter((option) => option.selected).map((option) => option.value), ["1"]);
});
