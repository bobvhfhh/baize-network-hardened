import { test } from "node:test";
import assert from "node:assert/strict";

import { expectedRequestOrigin, sameOriginRequest } from "../src/lib/request-origin.js";
import { startServer } from "../src/server.js";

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
