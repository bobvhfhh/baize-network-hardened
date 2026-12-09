import { once } from "node:events";

import { startServer } from "../../src/server.js";
import { isFetchForbiddenPort } from "./fetch-safe-port.js";

export async function startFetchSafeServer(options) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const server = startServer(options);
    await once(server, "listening");
    if (!isFetchForbiddenPort(server.address().port)) return server;
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
  throw new Error("Unable to start a panel on a Fetch-safe port after 100 attempts");
}
