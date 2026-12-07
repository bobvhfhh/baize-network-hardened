import assert from "node:assert/strict";
import test from "node:test";

import { state } from "../public/js/state.js";
import { renderCertificatesSettingsView } from "../public/js/views/zone/certificates-view.js";
import { HttpError } from "../src/lib/http-error.js";
import { CertificatesService } from "../src/services/cloudflare/certificates-service.js";

const zoneId = "a".repeat(32);
const csr = "-----BEGIN CERTIFICATE REQUEST-----\nsynthetic-csr\n-----END CERTIFICATE REQUEST-----";

test("Origin CA requires a PEM CSR and a supported validity before any upstream write", async () => {
  const writes = [];
  const service = new CertificatesService({ cloudflareClient: {
    async post(path, body) { writes.push({ path, body }); return { result: { id: "origin-1" } }; },
  } });
  for (const invalid of [{}, { csr: "" }, { csr: "invalid" }, { csr, requestedValidity: 100 },
    { csr, requestedValidity: 0 }, { csr, requestedValidity: -7 }, { csr, requestedValidity: null }]) {
    await assert.rejects(service.createOriginCertificate(zoneId, { hostnames: "example.com", ...invalid }),
      { statusCode: 400 });
  }
  assert.deepEqual(writes, []);
  for (const days of [7, 30, 90, 365, 730, 1095, 5475]) {
    await service.createOriginCertificate(zoneId, { hostnames: "example.com", csr, requestedValidity: days });
  }
  assert.deepEqual(writes.map(({ body }) => body.requested_validity), [7, 30, 90, 365, 730, 1095, 5475]);
  assert.ok(writes.every(({ body }) => body.csr === csr));
});

test("Universal SSL failures and malformed responses remain unknown", async () => {
  for (const get of [async () => { throw new HttpError(403, "not allowed"); },
    ...[null, {}, [], { enabled: "false" }].map((result) => async () => ({ result }))]) {
    const service = new CertificatesService({ cloudflareClient: { get } });
    const result = await service.getUniversalSsl(zoneId);
    assert.equal(result.universalSsl, null);
    assert.ok(result.warning);
  }
  for (const enabled of [true, false]) {
    const service = new CertificatesService({ cloudflareClient: { async get() { return { result: { enabled } }; } } });
    assert.equal((await service.getUniversalSsl(zoneId)).universalSsl.enabled, enabled);
  }
});

test("certificate view renders unknown Universal SSL without claiming activation", (t) => {
  const previous = { ...state };
  t.after(() => Object.assign(state, previous));
  Object.assign(state, { universalSsl: null, customCertificates: [], originCertificates: [], certificateWarnings: [] });
  const html = renderCertificatesSettingsView();
  assert.doesNotMatch(html, /● 已激活/);
  assert.match(html, /状态未知/);
});

test("Universal SSL respects the explicit disabled flag over authority metadata", async () => {
  const service = new CertificatesService({ cloudflareClient: { async get() {
    return { result: { enabled: false, value: "auto", certificate_authority: "google" } };
  } } });
  assert.equal((await service.getUniversalSsl(zoneId)).universalSsl.enabled, false);
});
