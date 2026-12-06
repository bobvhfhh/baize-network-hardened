import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

const accountId = "a".repeat(32);
const tunnelId = "b".repeat(32);
const apiToken = "synthetic-tunnel-management-token";
const connectorToken = "synthetic-tunnel-connector-token";

function createService(makeResponse, { requestTimeoutMs = 1000 } = {}) {
  const requests = [];
  const cloudflareClient = new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken,
    authType: "api_token",
    requestTimeoutMs,
    async fetchImpl(url, options) {
      requests.push({ url: String(url), ...options });

      if (new URL(url).pathname.endsWith("/accounts")) {
        return Response.json({ success: true, result: [{ id: accountId }] });
      }

      assert.equal(new URL(url).pathname,
        `/client/v4/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`);
      assert.equal(options.method, "GET");
      return makeResponse(options);
    },
  });

  return { service: new DeveloperResourcesService({ cloudflareClient }), requests };
}

test("Tunnel token retrieval unwraps the Cloudflare JSON result", async () => {
  const { service, requests } = createService(() => Response.json({
    success: true,
    result: connectorToken,
    errors: [],
    messages: [],
  }));

  assert.deepEqual(await service.getTunnelToken(accountId, tunnelId), {
    accountId,
    tunnelId,
    token: connectorToken,
  });
  assert.equal(requests.length, 2);
  assert.equal(requests.at(-1).headers.get("Authorization"), `Bearer ${apiToken}`);
});

test("Tunnel HTTP 200 failure envelopes are rejected and management credentials are redacted", async () => {
  const { service } = createService(() => Response.json({
    success: false,
    result: null,
    errors: [{ message: `Token unavailable: ${apiToken}` }],
  }));

  await assert.rejects(service.getTunnelToken(accountId, tunnelId), (error) => {
    assert.equal(error.statusCode, 502);
    assert.match(error.message, /Token unavailable: \[redacted\]/);
    assert.doesNotMatch(error.message, new RegExp(apiToken));
    return true;
  });
});

test("Tunnel token retrieval rejects malformed envelopes and non-string or empty results", async (t) => {
  const cases = [
    ["object", { success: true, result: { token: connectorToken } }],
    ["array", { success: true, result: [connectorToken] }],
    ["number", { success: true, result: 123 }],
    ["boolean", { success: true, result: true }],
    ["null", { success: true, result: null }],
    ["missing result", { success: true }],
    ["empty result", { success: true, result: "" }],
    ["whitespace result", { success: true, result: " \n\t" }],
    ["missing success", { result: connectorToken }],
    ["non-boolean success", { success: "true", result: connectorToken }],
  ];

  for (const [label, body] of cases) {
    await t.test(label, async () => {
      const { service } = createService(() => Response.json(body));
      await assert.rejects(service.getTunnelToken(accountId, tunnelId),
        (error) => error.statusCode === 502);
    });
  }

  for (const body of ["<html>unavailable</html>", "null", "", connectorToken]) {
    await t.test(`invalid JSON response ${JSON.stringify(body)}`, async () => {
      const { service } = createService(() => new Response(body));
      await assert.rejects(service.getTunnelToken(accountId, tunnelId),
        (error) => error.statusCode === 502);
    });
  }
});

test("Tunnel token deadline includes its JSON body and cancels a stalled stream", async () => {
  let signal;
  let cancelled = 0;
  const { service } = createService((options) => {
    signal = options.signal;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"success":true,"result":"'));
      },
      cancel() { cancelled += 1; },
    }));
  }, { requestTimeoutMs: 30 });

  await assert.rejects(service.getTunnelToken(accountId, tunnelId),
    (error) => error.statusCode === 504);
  assert.equal(signal.aborted, true);
  assert.equal(cancelled, 1);
});

test("Tunnel token retrieval safely rejects an interrupted response body", async () => {
  const { service } = createService(() => new Response(new ReadableStream({
    start(controller) { controller.error(new Error(`private transport detail ${apiToken}`)); },
  })));

  await assert.rejects(service.getTunnelToken(accountId, tunnelId), (error) => {
    assert.equal(error.statusCode, 502);
    assert.doesNotMatch(error.message, /private transport detail/);
    assert.doesNotMatch(error.message, new RegExp(apiToken));
    return true;
  });
});
