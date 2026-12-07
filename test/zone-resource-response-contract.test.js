import assert from "node:assert/strict";
import test from "node:test";

import { CertificatesService } from "../src/services/cloudflare/certificates-service.js";
import { FirewallRulesService } from "../src/services/cloudflare/firewall-rules-service.js";
import { PageRulesService } from "../src/services/cloudflare/page-rules-service.js";

const zoneId = "a".repeat(32);
const ruleId = "b".repeat(32);
const phase = "http_request_firewall_custom";
const customInput = {
  certificate: "-----BEGIN CERTIFICATE-----data-----END CERTIFICATE-----",
  privateKey: "-----BEGIN PRIVATE KEY-----secret-----END PRIVATE KEY-----",
};
const pageRule = {
  id: ruleId, status: "active", priority: 7,
  targets: [{ target: "url", constraint: { operator: "matches", value: "example.com/*" } }],
  actions: [{ id: "edge_cache_ttl", value: 86400 }],
};
const legacyRule = { id: ruleId, action: "block", filter: { id: "c".repeat(32), expression: "true" } };
const malformedItems = [null, {}, [], "broken", { id: 123 }];

for (const method of ["listCustomCertificates", "listOriginCertificates"]) {
  test(method + " maps malformed certificate entries to an upstream error", async () => {
    for (const item of malformedItems) {
      const service = new CertificatesService({ cloudflareClient: { async get() { return { result: [item] }; } } });
      await assert.rejects(service[method](zoneId), { statusCode: 502 });
    }
  });
}

for (const method of ["uploadCustomCertificate", "createOriginCertificate"]) {
  test(method + " rejects missing write confirmation instead of returning an empty certificate", async () => {
    for (const result of malformedItems) {
      const service = new CertificatesService({ cloudflareClient: { async post() { return { result }; } } });
      await assert.rejects(service[method](zoneId, method === "uploadCustomCertificate"
        ? customInput : { hostnames: ["example.com"], csr: "-----BEGIN CERTIFICATE REQUEST-----data-----END CERTIFICATE REQUEST-----" }), { statusCode: 502 });
    }
  });
}

test("certificate normalization preserves public data and omits private keys", async () => {
  const custom = { id: "custom-cert", hosts: ["example.com"], private_key: "synthetic-secret" };
  const origin = { id: "origin-cert", hostnames: ["example.com"], certificate: customInput.certificate, private_key: "synthetic-secret" };
  const service = new CertificatesService({ cloudflareClient: {
    async get(path) { return { result: path === "certificates" ? [origin] : [custom] }; },
  } });
  const certificates = [...await service.listCustomCertificates(zoneId), ...await service.listOriginCertificates(zoneId)];
  assert.deepEqual(certificates.map(({ id }) => id), ["custom-cert", "origin-cert"]);
  assert.equal(JSON.stringify(certificates).includes("synthetic-secret"), false);
});

test("legacy firewall lists and writes reject malformed rules with an upstream error", async () => {
  for (const item of [...malformedItems, { ...legacyRule, filter: null }]) {
    const service = new FirewallRulesService({ cloudflareClient: {
      async get() { return { result: [item] }; },
      async post() { return { result: item }; },
    } });
    await assert.rejects(service.listRules(zoneId), { statusCode: 502 });
    await assert.rejects(service.createRule(zoneId, { type: "custom", action: "block", target: "true" }),
      { statusCode: 502 });
  }
});

test("modern WAF malformed rules produce a phase warning instead of a TypeError", async () => {
  for (const item of malformedItems) {
    const service = new FirewallRulesService({ cloudflareClient: {
      async get() { return { result: { id: "ruleset-1", rules: [item] } }; },
    } });
    await assert.rejects(service.getRulesetEntrypoint(zoneId, phase), { statusCode: 502 });
    const state = await service.getRulesetState(zoneId);
    assert.equal(state.warnings.length, 2);
    assert.doesNotMatch(state.warnings.join(" "), /TypeError|Cannot read properties/);
  }
});

test("page rule lists and creation validate returned targets and actions", async () => {
  for (const item of [...malformedItems, { ...pageRule, actions: [null] }, { ...pageRule, targets: [null] }]) {
    const service = new PageRulesService({ cloudflareClient: {
      async get() { return { result: [item] }; },
      async post() { return { result: item }; },
    } });
    await assert.rejects(service.listRules(zoneId), { statusCode: 502 });
    await assert.rejects(service.createRule(zoneId, { urlPattern: "example.com/*", cacheLevel: "bypass" }),
      { statusCode: 502 });
  }
});

test("valid empty lists and advanced page rule fields remain readable", async () => {
  const empty = { async get() { return { result: [] }; } };
  assert.deepEqual(await new CertificatesService({ cloudflareClient: empty }).listCustomCertificates(zoneId), []);
  assert.deepEqual(await new CertificatesService({ cloudflareClient: empty }).listOriginCertificates(zoneId), []);
  assert.deepEqual(await new FirewallRulesService({ cloudflareClient: empty }).listRules(zoneId), []);
  assert.deepEqual(await new PageRulesService({ cloudflareClient: empty }).listRules(zoneId), []);
  const service = new PageRulesService({ cloudflareClient: { async get() { return { result: [pageRule] }; } } });
  const [normalized] = await service.listRules(zoneId);
  assert.deepEqual(normalized.actions, pageRule.actions);
  assert.deepEqual(normalized.targets, pageRule.targets);
  assert.equal(normalized.priority, 7);
});
