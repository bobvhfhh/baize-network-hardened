import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { Server } from "node:net";
import test from "node:test";

import { allocateFetchSafePort, isFetchForbiddenPort, listenOnFetchSafePort } from "./helpers/fetch-safe-port.js";
import { allocatePanelPort } from "./helpers/panel-test-environment.js";

function assignPorts(t, ports) {
  const bound = new Map();
  const events = [];
  let next = 0;

  t.mock.method(Server.prototype, "listen", function (port, host, callback) {
    assert.equal(port, 0);
    assert.equal(host, "127.0.0.1");
    assert.equal(bound.has(this), false, "previous listener must close before retrying");
    const assigned = ports[next++];
    assert.ok(assigned, "unexpected extra allocation");
    bound.set(this, assigned);
    events.push(["listen", assigned]);
    setImmediate(() => {
      this.emit("listening");
      callback?.();
    });
    return this;
  });
  t.mock.method(Server.prototype, "address", function () {
    return bound.has(this) ? { address: "127.0.0.1", family: "IPv4", port: bound.get(this) } : null;
  });
  t.mock.method(Server.prototype, "close", function (callback) {
    const assigned = bound.get(this);
    assert.ok(assigned, "only a bound listener can close");
    setImmediate(() => {
      bound.delete(this);
      events.push(["close", assigned]);
      this.emit("close");
      callback?.();
    });
    return this;
  });

  return { bound, events };
}

test("allocatePanelPort retries Fetch-forbidden assigned ports before returning a usable port", async (t) => {
  const ports = [4045, 5060, 6000, 6566, 6666, 6697, 10080, 16000];
  const { bound, events } = assignPorts(t, ports);

  assert.equal(await allocatePanelPort(), 16000);
  assert.deepEqual(events, ports.flatMap((port) => [["listen", port], ["close", port]]));
  assert.equal(bound.size, 0, "allocation releases every probe before returning");
});

test("allocatePanelPort closes a safe probe and retains its no-argument API", async (t) => {
  const { bound, events } = assignPorts(t, [16001]);

  assert.equal(await allocatePanelPort(), 16001);
  assert.deepEqual(events, [["listen", 16001], ["close", 16001]]);
  assert.equal(bound.size, 0);
});

test("allocatePanelPort propagates listening errors", async (t) => {
  const failure = Object.assign(new Error("test bind denied"), { code: "EACCES" });
  t.mock.method(Server.prototype, "listen", function () {
    setImmediate(() => this.emit("error", failure));
    return this;
  });

  await assert.rejects(allocatePanelPort(), (error) => error === failure);
});

test("Fetch port blocking covers the standard's forbidden ports", () => {
  const ports = [
    0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77,
    79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135,
    137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531,
    532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720,
    1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
    6669, 6679, 6697, 10080,
  ];
  for (const port of ports) {
    assert.equal(isFetchForbiddenPort(port), true, `forbidden port ${port}`);
  }
  assert.equal(isFetchForbiddenPort("6000"), true);
});

test("Fetch port blocking permits HTTP ports and safe neighbors in the dynamic range", () => {
  for (const port of [80, 443, 1024, 1718, 1721, 1722, 1724, 2048, 2050, 3658, 3660,
    4044, 4046, 4189, 4191, 5059, 5062, 5999, 6001, 6565, 6567, 6664, 6670,
    6678, 6680, 6696, 6698, 10079, 10081, 15000, 65535]) {
    assert.equal(isFetchForbiddenPort(port), false, `allowed port ${port}`);
  }
});

test("safe listening closes forbidden listeners and retains the final safe listener", async (t) => {
  const { bound, events } = assignPorts(t, [4190, 6679, 16002]);
  const server = new Server();

  assert.equal(await listenOnFetchSafePort(server), 16002);
  assert.deepEqual(events, [
    ["listen", 4190], ["close", 4190], ["listen", 6679], ["close", 6679], ["listen", 16002],
  ]);
  assert.equal(bound.get(server), 16002);
  assert.equal(server.listenerCount("listening"), 0);
  assert.equal(server.listenerCount("error"), 0);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(bound.size, 0);
});

test("safe allocation closes every forbidden probe when its retry limit is reached", async (t) => {
  const { bound, events } = assignPorts(t, Array(100).fill(6000));

  await assert.rejects(allocateFetchSafePort(), /Fetch-safe port after 100 attempts/);
  assert.equal(events.length, 200);
  assert.equal(bound.size, 0);
});

test("safe listening propagates synchronous bind failures and removes its listeners", async (t) => {
  const server = new Server();
  const failure = new Error("test synchronous bind failure");
  t.mock.method(server, "listen", () => { throw failure; });

  await assert.rejects(listenOnFetchSafePort(server), (error) => error === failure);
  assert.equal(server.listenerCount("listening"), 0);
  assert.equal(server.listenerCount("error"), 0);
});

test("safe listening propagates close errors without starting another listener", async (t) => {
  const { events } = assignPorts(t, [6000]);
  const server = new Server();
  const failure = new Error("test close failure");
  t.mock.method(server, "close", (callback) => { setImmediate(() => callback(failure)); });

  await assert.rejects(listenOnFetchSafePort(server), (error) => error === failure);
  assert.deepEqual(events, [["listen", 6000]]);
});

test("safe listening serves real Fetch requests on the returned port", async (t) => {
  const server = createHttpServer((request, response) => response.end("fetch-safe"));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const port = await listenOnFetchSafePort(server);
  assert.equal(isFetchForbiddenPort(port), false);
  assert.equal(server.listening, true);
  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "fetch-safe");
});
