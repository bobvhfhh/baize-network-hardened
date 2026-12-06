import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { removeWorker } from "../public/js/api.js";
import { createApp } from "../src/app.js";
import { WorkersController } from "../src/controllers/workers-controller.js";
import { HttpError } from "../src/lib/http-error.js";
import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const accountId = "1".repeat(32);
const apiToken = "synthetic-response-contract-token";
const jsonOperations = [
  ["JSON DELETE", (client) => client.delete("resource")],
  ["multipart PUT", (client) => client.putMultipart("resource", new FormData())],
  ["multipart PATCH", (client) => client.patchMultipart("resource", new FormData())],
  ["DELETE accepting empty bodies", (client) => client.deleteAny("resource")],
];

function createClient(fetchImpl) {
  return new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken,
    authType: "api_token",
    fetchImpl,
  });
}

test("Cloudflare 2xx JSON errors propagate as gateway failures instead of success statuses", async () => {
  for (const [name, operation] of jsonOperations) {
    for (const status of [200, 202]) {
      const client = createClient(async () => Response.json({
        success: false,
        errors: [{ message: `write rejected: ${apiToken}` }],
      }, { status }));

      await assert.rejects(operation(client), (error) => {
        assert.ok(error instanceof HttpError, name);
        assert.equal(error.statusCode, 502, name);
        assert.equal(error.message, "write rejected: [redacted]", name);
        return true;
      });
    }
  }
});

test("Cloudflare JSON operations reject malformed nonempty envelopes and nonboolean success", async () => {
  const bodies = [
    "<html>Upstream unavailable</html>",
    "{",
    "null",
    "[]",
    JSON.stringify({ result: {} }),
    JSON.stringify({ success: "false", result: {} }),
    JSON.stringify({ success: 1, result: {} }),
    JSON.stringify({ success: false, errors: "invalid errors shape" }),
    JSON.stringify({ success: false, errors: [null, { message: {} }] }),
  ];

  for (const [name, operation] of jsonOperations) {
    for (const body of bodies) {
      const client = createClient(async () => new Response(body));
      await assert.rejects(operation(client), (error) => {
        assert.ok(error instanceof HttpError, `${name}: ${body}`);
        assert.equal(error.statusCode, 502, `${name}: ${body}`);
        return true;
      });
    }
  }
});

test("Cloudflare response contracts retain valid JSON, empty deletes, and raw resource bodies", async () => {
  for (const [, operation] of jsonOperations) {
    const payload = { success: true, result: { id: "resource" } };
    const client = createClient(async () => Response.json(payload));
    assert.deepEqual(await operation(client), payload);
  }

  for (const status of [200, 204]) {
    const client = createClient(async () => new Response(null, { status }));
    assert.deepEqual(await client.deleteAny("resource"), { success: true });
  }

  const noContentClient = createClient(async () => new Response(null, { status: 204 }));
  assert.deepEqual(await noContentClient.delete("resource"), { success: true, result: null });

  const rawBody = '{"success":false,"userContent":true}';
  const rawClient = createClient(async () => new Response(rawBody));
  assert.equal(await rawClient.getText("resource"), rawBody);
  assert.equal(await (await rawClient.getRaw("resource")).text(), rawBody);
  assert.equal(await (await rawClient.putRaw("resource", "value")).text(), rawBody);
});

test("Cloudflare preserves actual upstream error statuses and safely parses malformed error details", async () => {
  for (const [name, operation] of jsonOperations) {
    for (const status of [403, 429, 503]) {
      const client = createClient(async () => Response.json({
        success: false,
        errors: [{ message: `upstream rejected ${apiToken}` }],
      }, { status }));
      await assert.rejects(operation(client), (error) => {
        assert.equal(error.statusCode, status, name);
        assert.equal(error.message, "upstream rejected [redacted]", name);
        return true;
      });
    }
  }

  const client = createClient(async () => Response.json({
    errors: "malformed errors",
    success: false,
  }, { status: 403 }));
  await assert.rejects(client.getRaw("resource"), (error) => {
    assert.equal(error.statusCode, 403);
    return true;
  });
});

test("Cloudflare GraphQL rejects invalid envelopes while accepting its data response format", async () => {
  for (const payload of [
    null,
    {},
    { data: null },
    { data: [] },
    { data: {}, errors: "invalid errors" },
    { data: {}, errors: [null] },
    { errors: [{ message: "query failed" }] },
  ]) {
    const client = createClient(async () => Response.json(payload));
    await assert.rejects(client.graphql("query { viewer { } }"), (error) => error.statusCode === 502);
  }

  for (const errors of [undefined, null, []]) {
    const data = { viewer: { zones: [] } };
    const client = createClient(async () => Response.json({ data, errors }));
    assert.deepEqual(await client.graphql("query { viewer { } }"), data);
  }
});

test("a rejected upstream deletion reaches the browser API as a rejected request", async () => {
  const client = createClient(async (url) => {
    if (new URL(url).pathname.endsWith("/accounts")) {
      return Response.json({ success: true, result: [{ id: accountId }] });
    }

    return Response.json({ success: false, errors: [{ message: "upstream deletion rejected" }] });
  });
  const workersService = new WorkersService({ cloudflareClient: client });
  const controllerNames = [
    "analyticsController", "automationController", "cacheSettingsController", "certificatesController",
    "credentialsController", "developerResourcesController", "dnsRecordsController",
    "firewallRulesController", "operationHistoryController", "pageRulesController",
    "speedDeployController", "sslSettingsController", "zonesController",
  ];
  const app = createApp({
    ...Object.fromEntries(controllerNames.map((name) => [name, {}])),
    cloudflareClient: client,
    workersController: new WorkersController({ workersService }),
  });
  const server = createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = global.fetch;
  let observedStatus;
  global.fetch = async (url, options) => {
    const response = await originalFetch(new URL(url, origin), options);
    observedStatus = response.status;
    return response;
  };

  try {
    await assert.rejects(removeWorker("hello-worker", accountId), /upstream deletion rejected/);
    assert.equal(observedStatus, 502);
  } finally {
    global.fetch = originalFetch;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
