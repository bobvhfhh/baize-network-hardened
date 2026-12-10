import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createConfig } from "../src/config/env.js";
import { expectedRequestOrigin, sameOriginRequest } from "../src/lib/request-origin.js";
import { startServer } from "../src/server.js";
import { startFetchSafeServer } from "./helpers/fetch-safe-server.js";
import { removeTempDir } from "./helpers/remove-temp-dir.js";

test("same origin checks do not trust forwarded proto unless explicitly enabled", () => {
  const request = {
    headers: {
      host: "panel.example.com",
      origin: "https://panel.example.com",
      "x-forwarded-proto": "https",
    },
  };

  assert.equal(expectedRequestOrigin(request), "http://panel.example.com");
  assert.equal(sameOriginRequest(request), false);
  assert.equal(
    sameOriginRequest(request, {
      trustProxyHeaders: true,
    }),
    true
  );
});

test("trusted proxy origin checks use forwarded host and direct TLS safely", () => {
  const proxiedRequest = {
    headers: {
      host: "internal:3000",
      origin: "https://panel.example.com",
      "x-forwarded-host": "panel.example.com",
      "x-forwarded-proto": "https",
    },
    socket: {},
  };

  assert.equal(expectedRequestOrigin(proxiedRequest), "http://internal:3000");
  assert.equal(sameOriginRequest(proxiedRequest), false);
  assert.equal(
    expectedRequestOrigin(proxiedRequest, { trustProxyHeaders: true }),
    "https://panel.example.com"
  );
  assert.equal(sameOriginRequest(proxiedRequest, { trustProxyHeaders: true }), true);

  const directTlsRequest = {
    headers: {
      host: "panel.example.com",
      origin: "https://panel.example.com",
    },
    socket: { encrypted: true },
  };

  assert.equal(expectedRequestOrigin(directTlsRequest), "https://panel.example.com");
  assert.equal(sameOriginRequest(directTlsRequest), true);
});

test("same origin checks prefer an explicit public origin in production", () => {
  const request = {
    headers: {
      host: "internal:3000",
      origin: "https://panel.example.com",
      "x-forwarded-proto": "http",
    },
  };

  assert.equal(
    sameOriginRequest(request, {
      publicOrigin: "https://panel.example.com",
    }),
    true
  );
  assert.equal(
    sameOriginRequest({
      headers: {
        ...request.headers,
        origin: "https://evil.example.com",
      },
    }, {
      publicOrigin: "https://panel.example.com",
    }),
    false
  );
});

test("default loopback configuration pins Origin checks to its configured address and port", () => {
  const config = createConfig({ HOST: "127.0.0.1", PORT: "3300", PUBLIC_ORIGIN: "" });
  const localRequest = {
    headers: {
      host: "127.0.0.1:3300",
      origin: "http://127.0.0.1:3300",
    },
  };
  const reboundRequest = {
    headers: {
      host: "panel.attacker.test:3300",
      origin: "http://panel.attacker.test:3300",
    },
  };

  assert.equal(config.server.publicOrigin, "http://127.0.0.1:3300");
  assert.equal(sameOriginRequest(localRequest, { publicOrigin: config.server.publicOrigin }), true);
  assert.equal(sameOriginRequest(reboundRequest, { publicOrigin: config.server.publicOrigin }), false);
});

test("invalid configured origins fail closed instead of falling back to the request Host", () => {
  const reboundRequest = {
    headers: {
      host: "panel.attacker.test:3300",
      origin: "http://panel.attacker.test:3300",
    },
  };

  assert.equal(expectedRequestOrigin(reboundRequest, { publicOrigin: "not a URL" }), "");
  assert.equal(sameOriginRequest(reboundRequest, { publicOrigin: "not a URL" }), false);
  assert.throws(
    () => startServer({ config: { server: { host: "127.0.0.1", publicOrigin: "not a URL", secureCookies: false } } }),
    /PUBLIC_ORIGIN must be a valid HTTP or HTTPS origin/
  );
});

test("ephemeral loopback ports update the derived public origin after binding", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "network-origin-port-"));
  const config = createConfig({ DATA_DIR: dataDir, PORT: "0", SETUP_TOKEN: "test-setup-token" });
  const server = await startFetchSafeServer({ config, logger: { log() {} } });

  try {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const origin = `http://127.0.0.1:${port}`;

    assert.ok(port > 0);
    assert.equal(config.server.publicOrigin, origin);
    assert.equal(
      sameOriginRequest({ headers: { host: `127.0.0.1:${port}`, origin } }, config.server),
      true
    );

    const response = await fetch(`${origin}/api/setup/secret`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ setupToken: "test-setup-token" }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.ok(payload.secret);

    const reboundResponse = await fetch(`${origin}/api/setup/secret`, {
      method: "POST",
      headers: {
        Host: `panel.attacker.test:${port}`,
        Origin: `http://panel.attacker.test:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ setupToken: "test-setup-token" }),
    });

    assert.equal(reboundResponse.status, 403);
    assert.equal(Object.hasOwn(await reboundResponse.json(), "secret"), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await removeTempDir(dataDir);
  }
});

test("server requires an HTTPS public origin and Secure cookies for non-loopback binds", () => {
  assert.throws(
    () => startServer({ config: { server: { host: "0.0.0.0", publicOrigin: "", secureCookies: false } } }),
    /HTTPS PUBLIC_ORIGIN and SECURE_COOKIES=true/
  );
  assert.throws(
    () => startServer({ config: { server: { host: "0.0.0.0", publicOrigin: "not a URL", secureCookies: true } } }),
    /HTTPS PUBLIC_ORIGIN and SECURE_COOKIES=true/
  );
  assert.throws(
    () => startServer({ config: { server: { host: "0.0.0.0", publicOrigin: "http://panel.example.com", secureCookies: true } } }),
    /HTTPS PUBLIC_ORIGIN and SECURE_COOKIES=true/
  );
  assert.throws(
    () => startServer({ config: { server: { host: "0.0.0.0", publicOrigin: "https://panel.example.com", secureCookies: false } } }),
    /HTTPS PUBLIC_ORIGIN and SECURE_COOKIES=true/
  );
});
