import assert from "node:assert/strict";
import test from "node:test";

import { CertificatesController } from "../src/controllers/certificates-controller.js";
import { FirewallRulesController } from "../src/controllers/firewall-rules-controller.js";
import { PageRulesController } from "../src/controllers/page-rules-controller.js";
import { CertificatesService } from "../src/services/cloudflare/certificates-service.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { FirewallRulesService } from "../src/services/cloudflare/firewall-rules-service.js";
import { PageRulesService } from "../src/services/cloudflare/page-rules-service.js";

const zoneId = "a".repeat(32);
const certificateId = "certificate-1";
const ruleId = "b".repeat(32);
const rulesetId = "c".repeat(32);
const otherId = "d".repeat(32);
const operations = [
  {
    name: "Origin CA certificate", Service: CertificatesService, Controller: CertificatesController,
    dependency: "certificatesService", method: "deleteOrigin", params: { zoneId, certificateId },
    path: `/certificates/${certificateId}`, responseId: certificateId,
    expected: { id: certificateId }, message: "Cloudflare Origin CA 证书删除结果未确认。",
  },
  {
    name: "custom certificate", Service: CertificatesService, Controller: CertificatesController,
    dependency: "certificatesService", method: "delete", params: { zoneId, certificateId },
    path: `/zones/${zoneId}/custom_certificates/${certificateId}`, responseId: certificateId,
    expected: { id: certificateId }, message: "Cloudflare 自定义证书删除结果未确认。",
  },
  {
    name: "legacy firewall rule", Service: FirewallRulesService, Controller: FirewallRulesController,
    dependency: "firewallRulesService", method: "delete", params: { zoneId, ruleId },
    path: `/zones/${zoneId}/firewall/rules/${ruleId}`, responseId: ruleId,
    expected: { id: ruleId }, message: "Cloudflare 防火墙规则删除结果未确认。",
  },
  {
    name: "page rule", Service: PageRulesService, Controller: PageRulesController,
    dependency: "pageRulesService", method: "delete", params: { zoneId, ruleId },
    path: `/zones/${zoneId}/pagerules/${ruleId}`, responseId: ruleId,
    expected: { id: ruleId }, message: "Cloudflare 页面规则删除结果未确认。",
  },
  {
    name: "Ruleset rule", Service: FirewallRulesService, Controller: FirewallRulesController,
    dependency: "firewallRulesService", method: "deleteRulesetRule", params: { zoneId, rulesetId, ruleId },
    path: `/zones/${zoneId}/rulesets/${rulesetId}/rules/${ruleId}`, responseId: rulesetId,
    expected: { id: ruleId, rulesetId }, message: "Cloudflare Ruleset 规则删除结果未确认。",
  },
];

function deleteThroughController(operation, cloudflareClient) {
  const service = new operation.Service({ cloudflareClient });
  const controller = new operation.Controller({ [operation.dependency]: service });
  return controller[operation.method]({ params: operation.params });
}

function fixture(operation, makeResponse) {
  const requests = [];
  const client = new CloudflareClient({
    apiBaseUrl: "https://cloudflare.test/", endpointMode: "custom-https",
    authType: "api_token", apiToken: "synthetic-delete-confirmation-token",
    async fetchImpl(url, options) {
      requests.push({ method: options.method, path: url.pathname });
      assert.equal(options.method, "DELETE");
      assert.equal(url.pathname, operation.path);
      return makeResponse();
    },
  });
  return { requests, remove: () => deleteThroughController(operation, client) };
}

for (const operation of operations) {
  test(`${operation.name} deletion rejects other or invalid IDs before returning success`, async (t) => {
    for (const [name, id] of [
      ["another resource", otherId], ["different case", operation.responseId.toUpperCase()],
      ["empty", ""], ["null", null], ["boolean", false], ["number", 42], ["object", {}], ["array", []],
    ]) {
      await t.test(name, async () => {
        const api = fixture(operation, () => Response.json({ success: true, result: { id } }));
        let successReturns = 0;
        const deletion = api.remove().then((result) => { successReturns += 1; return result; });
        await assert.rejects(deletion, { name: "HttpError", statusCode: 502, message: operation.message });
        assert.equal(successReturns, 0);
        assert.deepEqual(api.requests, [{ method: "DELETE", path: operation.path }]);
      });
    }
  });

  test(`${operation.name} deletion accepts its matching response ID`, async () => {
    const result = operation.name === "Ruleset rule"
      ? { id: rulesetId, kind: "zone", phase: "http_request_firewall_custom", version: "2",
          rules: [{ id: otherId, action: "block", expression: "true" }] }
      : { id: operation.responseId };
    const api = fixture(operation, () => Response.json({ success: true, result }));
    assert.deepEqual(await api.remove(), { statusCode: 200, body: operation.expected });
    assert.deepEqual(api.requests, [{ method: "DELETE", path: operation.path }]);
  });

  test(`${operation.name} deletion accepts responses without a result ID and HTTP 204`, async (t) => {
    for (const [name, makeResponse] of [
      ["no result", () => Response.json({ success: true })],
      ["null result", () => Response.json({ success: true, result: null })],
      ["no id", () => Response.json({ success: true, result: {} })],
      ["array result without id", () => Response.json({ success: true, result: [] })],
      ["string result", () => Response.json({ success: true, result: "no-id" })],
      ["number result", () => Response.json({ success: true, result: 42 })],
      ["boolean result", () => Response.json({ success: true, result: false })],
      ["HTTP 204", () => new Response(null, { status: 204 })],
    ]) {
      await t.test(name, async () => {
        const api = fixture(operation, makeResponse);
        assert.deepEqual(await api.remove(), { statusCode: 200, body: operation.expected });
        assert.deepEqual(api.requests, [{ method: "DELETE", path: operation.path }]);
      });
    }
  });

  test(`${operation.name} deletion checks only an object's own ID`, async () => {
    const remove = (payload) => deleteThroughController(operation, { async delete() { return payload; } });
    for (const payload of [undefined, null, { result: Object.create({ id: otherId }) }]) {
      assert.deepEqual(await remove(payload), { statusCode: 200, body: operation.expected });
    }
    await assert.rejects(remove({ result: { id: undefined } }),
      { name: "HttpError", statusCode: 502, message: operation.message });
  });
}
