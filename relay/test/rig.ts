import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The relay as `wrangler dev` runs it, its storage in a folder of its own,
// with an Anthropic of its own that says what it is told to.

const listening = async (server: HttpServer) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
};

const freePort = async () => {
  const server = createServer();
  const port = await listening(server);
  server.close();
  await once(server, "close");
  return port;
};

// The API key it takes.
export const key = "sk-ant-test";
export const invite = "an-invite";

const anthropic = createServer((request, response) => {
  const its = request.headers["x-api-key"] === key;
  response.writeHead(its ? 200 : 401, { "content-type": "application/json" });
  response.end("{}");
});

export const startRelay = async () => {
  const claude = await listening(anthropic);
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const kept = await mkdtemp(join(tmpdir(), "multibots-relay-"));
  const vars = {
    ANTHROPIC_URL: `http://127.0.0.1:${claude}/v1`,
    CLOUD_INVITES: invite,
    CLOUD_KEY: "0".repeat(64),
  };
  const running = spawn(
    join(import.meta.dirname, "../node_modules/.bin/wrangler"),
    [
      "dev",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--local-upstream",
      address,
      "--persist-to",
      kept,
      ...Object.entries(vars).flatMap(([name, value]) => [
        "--var",
        `${name}:${value}`,
      ]),
    ],
    {
      cwd: join(import.meta.dirname, ".."),
      env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let said = "";
  for (const stream of [running.stdout, running.stderr])
    stream.on("data", (chunk) => {
      said += String(chunk);
    });
  const url = `http://${address}`;
  for (const until = Date.now() + 60_000; ;) {
    if ((await fetch(`${url}/join`).catch(() => null))?.ok) break;
    if (running.exitCode !== null || Date.now() > until)
      throw new Error(`wrangler dev didn't start.\n${said}`);
    await new Promise((wait) => setTimeout(wait, 200));
  }
  return {
    said: () => said,
    stop: async () => {
      anthropic.close();
      running.kill("SIGTERM");
      if (running.exitCode === null) await once(running, "exit");
      await rm(kept, { force: true, recursive: true });
    },
    url,
  };
};
