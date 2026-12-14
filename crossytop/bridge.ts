// Swift owns the window. This helper owns one authenticated connection,
// using the same installer and wire protocol as the other desktop clients.
import { linksOf } from "../src/features/library/links";
import { attachedIn } from "../src/shared/features/library";
import { describeTrigger } from "../src/shared/routines";
import { voices, languages, speeds } from "../src/shared/voice";
import { createInterface } from "node:readline";
import type { Args, Method, ResultOf } from "@wrkrsh/multibots-runtime";
import {
  Connection,
  dataFolder,
  ProtocolMismatch,
} from "@wrkrsh/multibots-runtime/connect";
import { ensureRuntime } from "@wrkrsh/multibots-runtime/install";
import {
  applyEdit,
  mergeElements,
  type WhiteboardEdit,
} from "@wrkrsh/whiteboard/scene";

const write = (frame: object) =>
  process.stdout.write(JSON.stringify(frame) + "\n");
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function connect() {
  const client = "Multibots CrossyTop";
  // An isolated profile must never install or replace the user's login service.
  if (process.env.MULTIBOTS_HOME) {
    try {
      return await Connection.open(dataFolder(), client);
    } catch (error) {
      if (error instanceof ProtocolMismatch) {
        error.connection?.close();
        throw error;
      }
      throw new Error(
        "Start the runtime for this MULTIBOTS_HOME. " + message(error),
      );
    }
  }
  let last = -1;
  return ensureRuntime({
    client,
    channel: "stable",
    verify: true,
    onProgress(progress) {
      if (progress.step === "downloading") {
        const percent = Math.floor((100 * progress.received) / progress.total);
        if (percent === last) return;
        last = percent;
      }
      write({ event: "progress", value: progress });
    },
  });
}

async function board(
  client: Connection,
  botId: string,
  edit: WhiteboardEdit | null,
) {
  let { elements } = (await client.call("call", {
    type: "whiteboard.get",
    botId,
  })) as ResultOf<"whiteboard.get">;
  if (edit) {
    const { changed } = applyEdit(elements, edit);
    await client.call("call", {
      type: "whiteboard.save",
      botId,
      elements: changed,
    });
    elements = mergeElements(elements, changed);
  }
  return elements.filter((element) => !element.isDeleted);
}

type Request = { id: number } & (
  | { method: "board"; args: [string, WhiteboardEdit | null] }
  | { [M in Method]: { method: M; args: Args<M> } }[Method]
);

async function respond(client: Connection, request: Request) {
  if (request.method === "board") return board(client, ...request.args);
  if (request.method === "call" && request.args[0]?.type === "bot.get") {
    const detail = (await client.call(
      "call",
      request.args[0],
    )) as ResultOf<"bot.get">;
    if (!detail) return null;
    const sent = new Set(
      detail.messages.flatMap(
        ({ files }) => files?.map((file) => file.path) ?? [],
      ),
    );
    return {
      ...detail,
      links: linksOf(detail.messages),
      libraryFiles: detail.files.filter(
        ({ path }) => !path.startsWith(attachedIn) || sent.has(path),
      ),
      routines: detail.routines.map((routine) => ({
        ...routine,
        summary: describeTrigger(routine, detail.webhooks[routine.id]),
      })),
    };
  }
  return client.call(request.method, ...request.args);
}

async function bridge() {
  const client = await connect();
  const input = createInterface({ input: process.stdin });
  write({ event: "voiceOptions", value: { voices, languages, speeds } });
  input.once("close", () => client.close());
  client.onClose(() => {
    input.close();
    process.stdin.pause();
  });
  for (const event of ["change", "state", "open"] as const)
    client.on(event, (value) => write({ event, value }));

  input.on("line", async (line) => {
    let id: number | undefined;
    try {
      const request: Request = JSON.parse(line);
      id = request.id;
      const result = await respond(client, request);
      write({ id, result: result ?? null });
    } catch (error) {
      if (id === undefined) {
        write({ event: "failed", value: message(error) });
        client.close();
      } else write({ id, error: message(error) });
    }
  });
}

await bridge().catch((error) => {
  write({ event: "failed", value: message(error) });
  process.exitCode = 1;
});
