// The native messaging host Chrome starts for the Multibots extension: the
// runtime's `browser-host <folder> <origin>`, through the script in the
// folder it set Chrome up with (./browser.ts). It only passes messages
// between the extension's stdio, which Chrome frames with their length, and
// the runtime's private socket for Chrome, a line each, after the socket's
// token.
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";

export const browserHost = (folder: string, origin: string | undefined) => {
  const frame = (line: string) => {
    const body = Buffer.from(line);
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    process.stdout.write(Buffer.concat([head, body]));
  };

  // Tells the extension why, then ends.
  const fail = (error: string): never => {
    frame(JSON.stringify({ error }));
    process.stdout.end(() => process.exit(1));
    throw new Error(error);
  };

  const read = <T>(name: string, missing: string): T => {
    try {
      return JSON.parse(readFileSync(join(folder, name), "utf8")) as T;
    } catch {
      return fail(missing);
    }
  };

  // Chrome names the extension that started it first.
  const { origin: expected } = read<{ origin: string }>(
    "host.json",
    "Set up Chrome in Multibots' settings.",
  );
  if (origin !== expected)
    fail("This extension is not the one Multibots set up.");
  const { socket: path, token } = read<{ socket: string; token: string }>(
    "connection.json",
    "Start Multibots on this computer.",
  );

  const socket = connect(path);
  socket.on("error", () => fail("Start Multibots on this computer."));
  socket.on("close", () => process.exit(0));
  socket.write(`${JSON.stringify({ token })}\n`);

  let lines = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    lines += chunk;
    for (let end = lines.indexOf("\n"); end >= 0; end = lines.indexOf("\n")) {
      frame(lines.slice(0, end));
      lines = lines.slice(end + 1);
    }
  });

  let input = Buffer.alloc(0);
  process.stdin.on("data", (chunk: Buffer) => {
    input = Buffer.concat([input, chunk]);
    while (input.length >= 4) {
      const length = input.readUInt32LE(0);
      if (input.length < 4 + length) break;
      const message = input.subarray(4, 4 + length).toString();
      input = input.subarray(4 + length);
      // One line on the socket however the extension spaced it.
      socket.write(`${JSON.stringify(JSON.parse(message))}\n`);
    }
  });
  process.stdin.on("end", () => process.exit(0));
};
