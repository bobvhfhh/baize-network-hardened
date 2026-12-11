import { createServer } from "node:http";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";

import { createContainer } from "./bootstrap.js";
import { createConfig } from "./config/env.js";

function isLoopbackHost(value) {
  const host = String(value || "").trim().toLowerCase().replace(/^\[|\]$/g, "");

  if (host === "localhost") {
    return true;
  }

  if (isIP(host) === 4) {
    return host.startsWith("127.");
  }

  return isIP(host) === 6 && host === "::1";
}

function hasHttpsPublicOrigin(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && Boolean(url.host);
  } catch {
    return false;
  }
}

function hasValidPublicOrigin(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) && Boolean(url.host);
  } catch {
    return false;
  }
}

export function startServer({
  config = createConfig(),
  containerFactory = createContainer,
  logger = console,
  setExitCode = (code) => { process.exitCode = code; },
} = {}) {
  if (
    !isLoopbackHost(config.server.host) &&
    (!hasHttpsPublicOrigin(config.server.publicOrigin) || config.server.secureCookies !== true)
  ) {
    throw new Error(
      "A non-loopback listener requires an HTTPS PUBLIC_ORIGIN and SECURE_COOKIES=true."
    );
  }

  if (String(config.server.publicOrigin || "").trim() && !hasValidPublicOrigin(config.server.publicOrigin)) {
    throw new Error("PUBLIC_ORIGIN must be a valid HTTP or HTTPS origin.");
  }

  const { app, panelAuthService, setupGuardService, sqliteStore } = containerFactory(config, { logger });
  const server = createServer(app);
  let databaseClosed = false;
  const closeDatabase = () => {
    if (databaseClosed) return;
    databaseClosed = true;
    sqliteStore.close();
  };
  const onListenError = (error) => {
    closeDatabase();
    if (server.listenerCount("error") === 0) throw error;
  };
  server.once("close", closeDatabase);
  server.once("error", onListenError);

  try {
    server.listen(config.server.port, config.server.host || "127.0.0.1", () => {
      server.off("error", onListenError);
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : config.server.port;
      const host = typeof address === "object" && address ? address.address : config.server.host;
      const displayHost = host.includes(":") ? `[${host}]` : host;

      if (config.server.port === 0 && config.server.publicOriginDerived) {
        const originHost = config.server.host.includes(":") && !config.server.host.startsWith("[")
          ? `[${config.server.host}]`
          : config.server.host;
        config.server.publicOrigin = `http://${originHost}:${port}`;
      }

      logger.log(`Cloudflare preferred panel listening on http://${displayHost}:${port}`);
      if (panelAuthService.getSetupState().setupRequired) {
        try {
          const wroteTokenFile = setupGuardService.persistForInitialSetup();
          const tokenSource = wroteTokenFile
            ? `read it inside the container from ${setupGuardService.tokenPath}`
            : "use the SETUP_TOKEN value configured for this container";

          logger.log(`Initial setup token is required before first setup: ${setupGuardService.mask()}`);
          logger.log(`Initial setup token is not printed in full; ${tokenSource}.`);
        } catch (error) {
          logger.error?.("Initial setup token persistence failed; stopping the panel.", error);
          closeDatabase();
          server.close();
          setExitCode(1);
        }
      }
    });
  } catch (error) {
    closeDatabase();
    throw error;
  }

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer({ config: createConfig() });
}
