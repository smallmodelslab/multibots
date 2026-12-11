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

type Block = { type: string; text?: string; content?: unknown };
type Request = { messages: { content: string | Block[] }[]; system: unknown };
// What it was asked, whole.
export const asked: string[] = [];

// Told `call <tool> <input>`, on a line of its own, it calls that tool, and then says what that gave;
// told anything else it says so.
const answerTo = ({ messages }: Request) => {
  const content = messages.at(-1)!.content;
  const blocks =
    typeof content === "string" ? [{ text: content, type: "text" }] : content;
  const result = blocks.find(({ type }) => type === "tool_result");
  if (result) return { text: `It gave: ${JSON.stringify(result.content)}` };
  const text = blocks.map((block) => block.text ?? "").join("");
  const [, tool, input] = /^call (\w+) (.*)$/m.exec(text) ?? [];
  return tool ? { input: input!, tool } : { text: `You said: ${text}` };
};

const anthropic = createServer((request, response) => {
  if (request.headers["x-api-key"] !== key) {
    response.writeHead(401, { "content-type": "application/json" });
    return response.end("{}");
  }
  if (request.method !== "POST") return response.end("{}");
  let body = "";
  request.on("data", (chunk) => {
    body += String(chunk);
  });
  request.on("end", () => {
    asked.push(body);
    const said = answerTo(JSON.parse(body) as Request);
    const events = [
      {
        message: {
          content: [],
          id: "msg_1",
          model: "claude-opus-5-5",
          role: "assistant",
          type: "message",
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        type: "message_start",
      },
      {
        content_block:
          said.tool === undefined
            ? { text: "", type: "text" }
            : {
                id: `toolu_${asked.length}`,
                input: {},
                name: said.tool,
                type: "tool_use",
              },
        index: 0,
        type: "content_block_start",
      },
      {
        delta:
          said.tool === undefined
            ? { text: said.text, type: "text_delta" }
            : { partial_json: said.input, type: "input_json_delta" },
        index: 0,
        type: "content_block_delta",
      },
      { index: 0, type: "content_block_stop" },
      {
        delta: {
          stop_reason: said.tool === undefined ? "end_turn" : "tool_use",
        },
        type: "message_delta",
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ];
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      events
        .map(
          (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        )
        .join(""),
    );
  });
});

// E2B, as far as making a machine and deleting it: the machines there are,
// by id, and how many there were; and what making one waits for.
export const machines = {
  made: 0,
  running: new Set<string>(),
  until: Promise.resolve(),
};
const e2b = createServer(async (request, response) => {
  const id = request.url!.split("/").at(-1)!;
  if (request.method === "DELETE") {
    response.writeHead(machines.running.delete(id) ? 204 : 404);
    return response.end();
  }
  if (request.method !== "POST" || !request.url!.endsWith("/sandboxes")) {
    response.writeHead(501);
    return response.end();
  }
  machines.made += 1;
  const sandboxID = `machine${machines.made}`;
  machines.running.add(sandboxID);
  await machines.until;
  response.writeHead(201, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      clientID: "test",
      envdVersion: "0.4.0",
      sandboxID,
      templateID: "base",
    }),
  );
});

export const startRelay = async () => {
  const claude = await listening(anthropic);
  const linux = `http://127.0.0.1:${await listening(e2b)}`;
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const kept = await mkdtemp(join(tmpdir(), "multibots-relay-"));
  const vars = {
    ANTHROPIC_URL: `http://127.0.0.1:${claude}/v1`,
    CLOUD_INVITES: invite,
    CLOUD_KEY: "0".repeat(64),
    E2B_API_KEY: "e2b_test",
    E2B_API_URL: linux,
    // Nothing answers in a machine: its commands fail.
    E2B_SANDBOX_URL: linux,
  };
  let said = "";
  const start = async () => {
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
    for (const stream of [running.stdout, running.stderr])
      stream.on("data", (chunk) => {
        said += String(chunk);
      });
    for (const until = Date.now() + 60_000; ;) {
      if ((await fetch(`${url}/join`).catch(() => null))?.ok) return running;
      if (running.exitCode !== null || Date.now() > until)
        throw new Error(`wrangler dev didn't start.\n${said}`);
      await new Promise((wait) => setTimeout(wait, 200));
    }
  };
  const stop = async () => {
    running.kill("SIGTERM");
    if (running.exitCode === null) await once(running, "exit");
  };
  const url = `http://${address}`;
  let running = await start();
  return {
    // Stops it and starts it again with what it kept.
    restart: async () => {
      await stop();
      running = await start();
    },
    said: () => said,
    stop: async () => {
      anthropic.close();
      e2b.close();
      await stop();
      await rm(kept, { force: true, recursive: true });
    },
    url,
  };
};
