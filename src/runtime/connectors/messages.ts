import type { Tool } from "@modelcontextprotocol/client";

import type { FeatureHost, Outgoing, Sent } from "../features";
import {
  callOf,
  guessedShape,
  messageOf,
  unshown,
} from "../features/appMessages";
import { inCatalog } from "./catalog";

// The calls that send someone a message, such as an email or a chat message:
// each waits for the user as a draft (`run.send`) and goes out by its sender
// (`sends`, ../features/connectors.ts), as Composio's do.

type Input = Record<string, unknown>;

// What a tool that sends a message is named for, or takes; others send keys,
// requests and the like.
const named = /CHAT|DM|DRAFT|MAIL|MESSAGE|REPL(Y|IES)|SMS|TEXT/;
const toSomeone =
  /^(to|recipient|channel|chat|conversation|phone|thread|user)s?_?(id|email|number)?s?$/i;

// The message a call sends, as a draft has it, or null for one that sends
// none. It fails for one a draft can't show.
export const messageIn = async (
  host: FeatureHost,
  { id, name }: { id: string; name: string },
  tool: Tool,
  input: Input,
): Promise<Outgoing | null> => {
  const own = inCatalog(id)?.messages?.(tool.name, input);
  if (own === false || (!own && tool.annotations?.readOnlyHint)) return null;
  // Named as Composio's are, `APP_SEND_EMAIL`, for what those say of a tool.
  const called = `APP_${tool.name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase()}`;
  const shape = guessedShape(called);
  const takes = Object.keys(tool.inputSchema.properties ?? {});
  if (
    !shape ||
    !(own || named.test(called) || takes.some((each) => toSomeone.test(each)))
  )
    return null;
  if (called.endsWith("_SEND_DRAFT")) throw new Error(unshown);
  const message = await messageOf(
    { args: input, tool: tool.name },
    /mail/i.test(id) ? { ...shape, kind: "email" } : shape,
    host,
    false,
  );
  return {
    ...message,
    app: name,
    by: "connectors",
    with: { ...message.with, connector: id },
  };
};

// The call one the user sent is, as they left it.
export const sentCall = (message: Sent) => {
  const { connector, tool } = message.with as {
    connector: string;
    tool: string;
  };
  return { id: connector, input: callOf(message), tool };
};
