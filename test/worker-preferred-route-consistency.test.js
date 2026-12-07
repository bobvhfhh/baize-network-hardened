import assert from "node:assert/strict";
import test from "node:test";

import { HttpError } from "../src/lib/http-error.js";
import { WorkersService } from "../src/services/cloudflare/workers-service.js";

const zoneId = "a".repeat(32);
const input = { zoneName: "example.com", scriptName: "demo", pattern: "cdn.example.com/*", preferredHostname: "preferred.example.net" };
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

function fixture({ beforeDns, cleanupError, existing = false } = {}) {
  let counter = 0;
  const routes = new Map(existing ? [["existing-route", { id: "existing-route", pattern: input.pattern, script: input.scriptName }]] : []);
  const deleted = [];
  const service = new WorkersService({ cloudflareClient: {
    async get() { return { result: [...routes.values()] }; },
    async post(path, body) {
      const route = { id: "route-" + ++counter, ...body };
      routes.set(route.id, route);
      return { result: route };
    },
    async delete(path) {
      const id = path.split("/").at(-1);
      deleted.push(id);
      if (cleanupError) throw cleanupError;
      routes.delete(id);
      return { result: { id } };
    },
  }, dnsRecordsService: {
    async upsertCnameRecord(zone, body) {
      if (beforeDns) await beforeDns();
      return { id: "dns-record", ...body };
    },
  } });
  return { service, routes, deleted };
}

test("a failed preferred route cannot roll back a concurrent successful deployment's route", async () => {
  const entered = deferred();
  const release = deferred();
  let writes = 0;
  const api = fixture({ async beforeDns() {
    if (++writes === 1) {
      entered.resolve();
      await release.promise;
      throw new HttpError(503, "first DNS write failed");
    }
  } });
  const first = api.service.createPreferredRoute(zoneId, input).then(() => null, (error) => error);
  await entered.promise;
  const second = api.service.createPreferredRoute(zoneId.toUpperCase(), input);
  await new Promise((resolve) => setImmediate(resolve));
  const writesBeforeRelease = writes;
  release.resolve();
  const [failure, success] = await Promise.all([first, second]);
  assert.equal(failure.statusCode, 503);
  assert.equal(api.routes.has(success.route.id), true, "the confirmed route still exists after both operations settle");
  assert.equal(writesBeforeRelease, 1);
});

test("preferred route failure reports unsuccessful rollback and the remaining route", async () => {
  const api = fixture({
    async beforeDns() { throw new HttpError(409, "DNS write failed"); },
    cleanupError: new HttpError(403, "rollback denied"),
  });
  await assert.rejects(api.service.createPreferredRoute(zoneId, input), (error) => {
    assert.match(error.message, /DNS write failed/);
    assert.match(error.message, /rollback denied/);
    assert.match(error.message, /route-1/);
    return true;
  });
  assert.equal(api.routes.size, 1);
});

test("a failed DNS write preserves an existing preferred route", async () => {
  const error = new HttpError(503, "DNS write failed");
  const api = fixture({ existing: true, async beforeDns() { throw error; } });
  await assert.rejects(api.service.createPreferredRoute(zoneId, input), (actual) => actual === error);
  assert.deepEqual(api.deleted, []);
  assert.equal(api.routes.has("existing-route"), true);
});
