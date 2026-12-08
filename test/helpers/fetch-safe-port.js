import { createServer } from "node:net";

// https://fetch.spec.whatwg.org/#port-blocking
const forbiddenPorts = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77,
  79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135,
  137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531,
  532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720,
  1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]);

export function isFetchForbiddenPort(port) {
  return forbiddenPorts.has(Number(port));
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

export async function listenOnFetchSafePort(server) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { promise, resolve, reject } = Promise.withResolvers();
    server.once("listening", resolve);
    server.once("error", reject);
    try {
      server.listen(0, "127.0.0.1");
      await promise;
    } finally {
      server.off("listening", resolve);
      server.off("error", reject);
    }

    const port = server.address().port;
    if (!isFetchForbiddenPort(port)) {
      return port;
    }
    await close(server);
  }

  throw new Error("Unable to listen on a Fetch-safe port after 100 attempts");
}

export async function allocateFetchSafePort() {
  const server = createServer();
  const port = await listenOnFetchSafePort(server);
  await close(server);
  return port;
}
