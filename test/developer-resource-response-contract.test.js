import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareClient } from "../src/services/cloudflare/cloudflare-client.js";
import { DeveloperResourcesService } from "../src/services/cloudflare/developer-resources-service.js";

const accountId = "1".repeat(32);
const namespaceId = "2".repeat(32);
const apiToken = "synthetic-kv-response-token";

function createKvService(makeResponse, { requestTimeoutMs = 1000 } = {}) {
  const requests = [];
  const cloudflareClient = new CloudflareClient({
    apiBaseUrl: "https://api.cloudflare.com/client/v4",
    apiToken,
    authType: "api_token",
    requestTimeoutMs,
    async fetchImpl(url, options) {
      requests.push({ url: String(url), ...options });
      return new URL(url).pathname.endsWith("/accounts")
        ? Response.json({ success: true, result: [{ id: accountId }] })
        : makeResponse(options);
    },
  });
  return { service: new DeveloperResourcesService({ cloudflareClient }), requests };
}

test("KV confirms the JSON success response before reporting a completed write", async () => {
  const bodies = [
    JSON.stringify({ success: false, errors: [{ message: apiToken }] }),
    JSON.stringify({ result: null }),
    JSON.stringify({ success: "true" }),
    "<html>unavailable</html>",
    "null",
    "",
  ];
  for (const body of bodies) {
    const { service } = createKvService(() => new Response(body));
    await assert.rejects(
      service.putKvValue(accountId, namespaceId, { key: "existing", value: "new value" }),
      (error) => {
        assert.equal(error.statusCode, 502, body);
        assert.doesNotMatch(error.message, new RegExp(apiToken));
        return true;
      }
    );
  }

  const { service } = createKvService(() => new Response(null, { status: 204 }));
  await assert.rejects(service.putKvValue(accountId, namespaceId, { key: "key", value: "value" }),
    (error) => error.statusCode === 502);
});

test("KV reads its success response fully and preserves the exact raw value bytes", async () => {
  let closed = false;
  const { service, requests } = createKvService(() => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"success":'));
    },
    pull(controller) {
      controller.enqueue(new TextEncoder().encode('true,"result":null}'));
      controller.close();
      closed = true;
    },
  })));
  const value = ' \n{"json":"remains text"}\r\n ';
  const result = await service.putKvValue(accountId, namespaceId, { key: " padded/key ", value });
  assert.deepEqual(result, { accountId, namespaceId, key: " padded/key " });
  assert.equal(closed, true);
  assert.equal(requests.at(-1).body, value);
  assert.equal(requests.at(-1).headers.get("Content-Type"), "text/plain; charset=utf-8");
  assert.match(requests.at(-1).url, /values\/%20padded%2Fkey%20$/);
});

test("KV stalled and interrupted write responses fail and release their request streams", async () => {
  let signal;
  let cancelled = 0;
  const { service } = createKvService((options) => {
    signal = options.signal;
    return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"success":')); },
      cancel() { cancelled += 1; },
    }));
  }, { requestTimeoutMs: 30 });
  await assert.rejects(service.putKvValue(accountId, namespaceId, { key: "key", value: "value" }),
    (error) => error.statusCode === 504);
  assert.equal(signal.aborted, true);
  assert.equal(cancelled, 1);

  const interrupted = createKvService(() => new Response(new ReadableStream({
    start(controller) { controller.error(new Error(`transport detail ${apiToken}`)); },
  })));
  await assert.rejects(interrupted.service.putKvValue(accountId, namespaceId, { key: "key", value: "value" }),
    (error) => {
      assert.equal(error.statusCode, 502);
      assert.doesNotMatch(error.message, /transport detail/);
      assert.doesNotMatch(error.message, new RegExp(apiToken));
      return true;
    });
});

test("resource listing rejects repeated cursors before another upstream request", async () => {
  for (const cursors of [["A", "A"], ["A", "B", "A"]]) {
    const requests = [];
    const service = new DeveloperResourcesService({ cloudflareClient: {
      async get(path, query) {
        requests.push({ path, query });
        assert.ok(requests.length <= cursors.length, "must stop before requesting a repeated cursor");
        return { result: [{ id: String(requests.length) }], result_info: { cursor: cursors[requests.length - 1] } };
      },
    } });
    await assert.rejects(
      service.listResourceItems({ listPath: () => "resources", listKeys: [] }, accountId),
      (error) => error.statusCode === 502
    );
    assert.equal(requests.length, cursors.length);
  }
});

test("resource listing bounds changing cursors and reported page counts", async () => {
  for (const pagination of ["cursor", "page"]) {
    let count = 0;
    const service = new DeveloperResourcesService({ cloudflareClient: {
      async get() {
        count += 1;
        assert.ok(count <= 1000, "must stop at the documented maximum page count");
        return { result: [], result_info: pagination === "cursor"
          ? { cursor: `cursor-${count}` }
          : { total_pages: 100000 } };
      },
    } });
    await assert.rejects(
      service.listResourceItems({ listPath: () => "resources", listKeys: [] }, accountId),
      (error) => error.statusCode === 502
    );
    assert.equal(count, 1000);
  }
});

test("resource listing preserves valid cursor and numbered pagination", async () => {
  for (const pagination of ["cursor", "page"]) {
    const requests = [];
    const service = new DeveloperResourcesService({ cloudflareClient: {
      async get(_path, query) {
        requests.push(query);
        return { result: [{ id: String(requests.length) }], result_info: pagination === "cursor"
          ? { cursor: requests.length < 3 ? `cursor-${requests.length}` : "" }
          : { total_pages: 3 } };
      },
    } });
    const items = await service.listResourceItems({ listPath: () => "resources", listKeys: [] }, accountId);
    assert.deepEqual(items, [{ id: "1" }, { id: "2" }, { id: "3" }]);
    assert.deepEqual(requests.map((query) => query.page), [1, 2, 3]);
    assert.deepEqual(requests.map((query) => query.cursor), pagination === "cursor"
      ? [undefined, "cursor-1", "cursor-2"]
      : [undefined, undefined, undefined]);
  }
});
