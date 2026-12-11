import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Tool } from "@modelcontextprotocol/client";

// The apps Multibots connects itself, as the Plugins page lists them. Each
// is an MCP server and what a bot needs to know to use it well, which its
// tools don't say.
export type CatalogEntry = {
  // Its name in the code bots write.
  id: string;
  name: string;
  // Where its MCP server is. One on the user's own computer is found again
  // each time it is reached, as its port may change, and fails saying what to
  // do when it isn't running there.
  url: string | ((computer: string) => Promise<string>);
  // Whether only the computer it was connected on reaches it.
  local?: true;
  // What the bot is told of it.
  use: string;
  // Tools of it no bot can use from outside it.
  hides?: (tool: Tool) => boolean;
  // Whether a call sends someone a message, which waits as a draft
  // (./messages.ts), where the tool's name doesn't tell, as of one to an
  // agent; failing for one a draft can't show, with what to do instead.
  messages?: (
    tool: string,
    input: Record<string, unknown>,
  ) => boolean | undefined;
};

// T3 Code's preview, device and other tools act on the thread that calls
// them, so they refuse a client that is in none.
const needsThread = ({ description, name }: Tool) =>
  /^(t3_)?(preview|device|html)_|^request_secret$/.test(name) ||
  Boolean(description?.includes("Needs an agent running inside a T3 thread"));

// The T3 Code running on this computer says where it listens.
const t3Url = async (computer: string) => {
  const home = process.env.T3CODE_HOME || join(homedir(), ".t3");
  const running = await readFile(
    join(home, "userdata/server-runtime.json"),
    "utf8",
  )
    .then((text) => JSON.parse(text) as { origin?: string })
    .catch(() => null);
  if (!running?.origin)
    throw new Error(
      `T3 Code isn't running on ${computer}. Open it there first.`,
    );
  return `${running.origin}/mcp`;
};

const apps: CatalogEntry[] = [
  {
    hides: needsThread,
    id: "multifactory",
    messages: (tool, { send, test }) => {
      // To the agents of a group.
      if (tool === "send_message") return false;
      // Without `send` it is left for the user to send there.
      if (tool === "reply_email") return send === true;
      if (tool !== "send_email") return undefined;
      if (test === true) return false;
      throw new Error(
        "The user sends it themselves: it waits in To send in Multifactory. Tell them it is ready there.",
      );
    },
    name: "Multifactory",
    url:
      process.env.MULTIBOTS_MULTIFACTORY ??
      "https://fleet-bobcat-154.convex.site/mcp",
    use: "the user's board of work and the coding agents on all their computers. startAgent starts one, on a computer listComputers shows; listTasks and sendTask work with the board.",
  },
  {
    id: "linear",
    name: "Linear",
    url: "https://mcp.linear.app/mcp",
    use: "the user's issues, projects and documents.",
  },
  {
    id: "notion",
    messages: (tool) => (/session/.test(tool) ? false : undefined),
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    use: "the user's pages and databases.",
  },
  {
    hides: needsThread,
    id: "t3",
    local: true,
    messages: (tool) => (/thread/.test(tool) ? false : undefined),
    name: "T3 Code",
    url: t3Url,
    use: "coding agents on the user's computer, each working in a thread of a project. projectList finds the project and threadLaunch starts a thread in it with a first message; threadWait waits until it rests, threadRead reads what it wrote and threadSend answers it.",
  },
];
export const catalog = apps.toSorted((a, b) => a.name.localeCompare(b.name));

export const inCatalog = (id: string) => catalog.find((each) => each.id === id);
