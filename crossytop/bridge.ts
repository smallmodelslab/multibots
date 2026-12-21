// Swift owns the window. This helper owns one authenticated connection,
// using the same installer and wire protocol as the other desktop clients.
import { linksOf } from "../src/features/library/links";
import { attachedIn } from "../src/shared/features/library";
import { describeOne, describeTrigger } from "../src/shared/routines";
import {
  computersOf,
  screenHold,
  mayOn,
  type ApprovalSettings,
} from "../src/shared/features/approvals";
import { teamBotId } from "../src/shared/features/team";
import {
  startsOf,
  type Template,
  type TemplateCard,
} from "../src/shared/features/templates";
import type { SuggestedRoutine } from "../src/shared/features/primary";
import { voices, languages, speeds } from "../src/shared/voice";
import { createInterface } from "node:readline";
import {
  draftHolds,
  draftOutcome,
  undecided,
  type Args,
  type Card,
  type Command,
  type Method,
  type ResultOf,
} from "@wrkrsh/multibots-runtime";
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
  | { method: "call"; args: [Command] }
  | { [M in Exclude<Method, "call">]: { method: M; args: Args<M> } }[Exclude<
      Method,
      "call"
    >]
);

// Keep presentation fields out of the original template used when adding a bot.
function starts(template: Template) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return template.routines.map((routine) => startsOf(routine, zone));
}

function presentCard(card: Card) {
  if (card.state !== "waiting") return card;
  if (card.kind === "template") {
    const { template } = card.data as TemplateCard;
    if (template) return { ...card, starts: starts(template) };
  }
  if (card.kind === "suggested-routine") {
    const { triggers } = card.data as SuggestedRoutine;
    const filters = triggers.flatMap(
      (trigger) => describeOne(trigger, null, undefined).narrowed,
    );
    return { ...card, filters };
  }
  return card;
}

async function respond(client: Connection, request: Request) {
  if (request.method === "board") return board(client, ...request.args);
  if (request.method === "call" && request.args[0]?.type === "feature") {
    const command = request.args[0];
    const result = await client.call("call", command);
    const { feature, name } = command;
    if (feature === "team" && (name === "create" || name === "join")) {
      return teamBotId(result as string);
    }
    if (feature === "templates" && name === "read" && result) {
      return { template: result, starts: starts(result as Template) };
    }
    if (feature === "approvals" && name === "settings") {
      const settings = result as ApprovalSettings;
      const state = await client.call("state");
      return {
        ...settings,
        screenHold:
          screenHold(state) ??
          (!settings.screens
            ? "Update Multibots on your server to configure computer use."
            : ""),
        choices: computersOf(state).map((computer) => ({
          ...computer,
          may: mayOn(settings.computers, computer),
        })),
        screenChoices: computersOf(state, true).map((computer) => ({
          ...computer,
          may: mayOn(settings.screens ?? {}, computer),
        })),
      };
    }
    return result;
  }
  if (request.method === "call" && request.args[0]?.type === "bot.get") {
    const detail = (await client.call(
      "call",
      request.args[0],
    )) as ResultOf<"bot.get">;
    if (!detail) return null;
    const hosts = detail.messages.some(({ draft }) => undecided(draft))
      ? (await client.call("state")).hosts
      : [];
    const sent = new Set(
      detail.messages.flatMap(
        ({ files }) => files?.map((file) => file.path) ?? [],
      ),
    );
    return {
      ...detail,
      messages: detail.messages.map(({ cards, draft, ...message }) => ({
        ...message,
        cards: cards?.map(presentCard),
        draft: draft && {
          ...draft,
          outcome: draftOutcome(draft),
          holds: undecided(draft) ? draftHolds(draft, detail.bot, hosts) : null,
        },
      })),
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
