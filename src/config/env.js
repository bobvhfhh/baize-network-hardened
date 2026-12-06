import { join } from "node:path";

import { projectRoot } from "./paths.js";
import { resolveCloudflareEndpoint } from "./cloudflare-endpoint.js";

function parsePositiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePort(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : fallback;
}

function parseBoolean(value, fallback = false) {
  const normalized = String(value ?? "").trim().toLowerCase();

  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }

  return fallback;
}

export function createConfig(env = process.env) {
  const dataDir = env.DATA_DIR || join(projectRoot, "data");
  const host = env.HOST || "127.0.0.1";
  const port = parsePort(env.PORT, 3000);
  const originHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const configuredPublicOrigin = String(env.PUBLIC_ORIGIN || "").trim();
  const endpointMode = env.CLOUDFLARE_API_ENDPOINT_MODE || "official";

  return {
    database: {
      path: env.SQLITE_PATH || join(dataDir, "panel.sqlite"),
      secretKey: env.PANEL_SECRET_KEY || "",
      secretKeyFile: env.PANEL_SECRET_KEY_FILE || "",
      secretPath: env.SECRET_KEY_PATH || join(dataDir, "secret.key"),
    },
    server: {
      host,
      port,
      publicOrigin: configuredPublicOrigin || `http://${originHost}:${port}`,
      publicOriginDerived: !configuredPublicOrigin,
      secureCookies: parseBoolean(env.SECURE_COOKIES, false),
      trustProxyHeaders: parseBoolean(env.TRUST_PROXY_HEADERS, false),
    },
    cloudflare: {
      apiBaseUrl: resolveCloudflareEndpoint(env.CLOUDFLARE_API_BASE_URL || undefined, endpointMode),
      endpointMode,
      requestTimeoutMs: parsePositiveNumber(env.CLOUDFLARE_REQUEST_TIMEOUT_MS, 15_000),
      zonesPerPage: 50,
    },
    features: {
      d1SqlConsoleAllowMutations: env.ENABLE_D1_SQL_MUTATIONS === "true",
      d1SqlConsoleEnabled: env.ENABLE_D1_SQL_CONSOLE === "true",
    },
    security: {
      rateLimitAddressAttempts: parsePositiveNumber(env.RATE_LIMIT_ADDRESS_ATTEMPTS, 30),
      rateLimitAttempts: parsePositiveNumber(env.RATE_LIMIT_ATTEMPTS, 8),
      rateLimitMaxBuckets: parsePositiveNumber(env.RATE_LIMIT_MAX_BUCKETS, 10_000),
      rateLimitWindowMs: parsePositiveNumber(env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
      setupToken: env.SETUP_TOKEN || "",
      setupTokenPath: env.SETUP_TOKEN_PATH || join(dataDir, "setup-token.txt"),
    },
    session: {
      ttlDays: parsePositiveNumber(env.SESSION_TTL_DAYS, 30),
    },
  };
}
