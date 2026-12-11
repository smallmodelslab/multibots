import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import type { PageInfo, PagesCommands } from "../../shared/features/pages";
import { bot, folder, rested, server, started, type Server } from "../rig";

// A bot's pages (./features/pages.ts) from the bot's tools to what its user
// and a link's visitors open, with a relay that keeps them in memory and
// checks who changes one as relay/src/pages.ts does.

// What the review of a call that makes or changes a page answers
// (./approvals.ts).
const allow = JSON.stringify({ verdict: "allow" });

const makeRelay = () => {
  const pages = new Map<string, { html: string; title: string }>();
  const gone = new Set<string>();
  const relay = {
    ask: async (path: string, init: RequestInit = {}) => {
      if (relay.down) throw new Error("no network");
      const id = /^\/page\/([0-9a-f]{32})$/.exec(path)![1]!;
      const secret = new Headers(init.headers)
        .get("authorization")!
        .slice("Bearer ".length);
      const owns = createHash("sha256").update(secret).digest("hex");
      if (!owns.startsWith(id)) return new Response(null, { status: 401 });
      if (init.method === "DELETE") {
        if (pages.delete(id)) gone.add(id);
        return new Response(null, { status: 204 });
      }
      if (gone.has(id)) return new Response(null, { status: 410 });
      pages.set(id, JSON.parse(init.body as string));
      return Response.json({ url: `https://relay/page/${id}` });
    },
    down: false,
    shown: () => pages.size,
    at: (url: string) => pages.get(url.split("/").at(-1)!),
  };
  return relay;
};

const ask =
  ({ bots }: Server, botId: string) =>
  <K extends keyof PagesCommands>(name: K, input: PagesCommands[K]["input"]) =>
    bots.handle({
      botId,
      feature: "pages",
      input,
      name,
      type: "feature",
    }) as Promise<PagesCommands[K]["result"]>;

const say = async (
  at: Server,
  botId: string,
  text: string,
  replies: number,
) => {
  await at.bots.handle({ botId, text, type: "bot.send", uploads: [] });
  return rested(at, botId, replies);
};

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const html = `<h1>Signups</h1><img src="charts/one.png" alt="Growth"><p id="total"></p><script>page.onData(({ total }) => { document.querySelector("#total").textContent = total; });</script>`;

test("a page is edited in place, its numbers without its layout, and shows a card only for a new look", async () => {
  const asked: string[] = [];
  const says: Parameters<typeof server>[0]["says"] = [];
  const dir = await folder();
  const one = await started(server({ asked, dir, says }));
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const library = join(dir, botId, "files", "charts");
    await mkdir(library, { recursive: true });
    await writeFile(join(library, "one.png"), Buffer.from(pixel, "base64"));
    const page = ask(one, botId);

    says.push(
      {
        input: { data: {}, html: '<img src="no.png">', title: "X" },
        tool: "make_page",
      },
      allow,
      {
        input: { data: { total: 12 }, html, title: "Signups" },
        tool: "make_page",
      },
      allow,
    );
    const made = await say(one, botId, "Make a page", 2);
    assert.ok(
      asked.some((each) => each.includes("The image no.png is not in")),
    );
    const [card] = made.messages.flatMap(({ cards = [] }) => cards);
    const [first] = await page("list", null);
    assert.deepEqual(card?.data, { page: first!.id, title: "Signups" });
    assert.equal(card?.state, "done");
    assert.ok(
      (await page("frame", first!.id)).includes(
        `src="data:image/png;base64,${pixel}"`,
      ),
    );

    const edit = (input: object) => ({
      input: { page: first!.id, ...input },
      tool: "edit_page",
    });
    says.push(edit({ data: { total: 13 } }), allow);
    await say(one, botId, "Refresh it", 3);
    const [refreshed] = await page("list", null);
    assert.equal(refreshed!.layoutAt, first!.layoutAt);
    assert.ok(refreshed!.at > first!.at);
    assert.deepEqual(await page("data", first!.id), { total: 13 });

    // Two changes in one step are both kept.
    says.push([
      edit({ data: { total: 14 } }),
      edit({ data: { best: 5 }, title: "Growth" }),
    ]);
    says.push(allow, allow);
    await say(one, botId, "Refresh it again", 5);
    assert.deepEqual(await page("data", first!.id), { best: 5, total: 14 });

    says.push(
      edit({ edits: [{ find: "p", replace: "q" }] }),
      allow,
      edit({ edits: [{ find: "<h1>Signups</h1>", replace: "<h1>New</h1>" }] }),
      allow,
    );
    const changed = await say(one, botId, "Rename its heading", 7);
    assert.ok(asked.some((each) => each.includes("Nothing was changed.")));
    assert.ok((await page("frame", first!.id)).includes("<h1>New</h1>"));
    assert.equal((await page("list", null))[0]!.title, "Growth");
    assert.equal(changed.messages.flatMap(({ cards = [] }) => cards).length, 3);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a shared page's link follows its changes, says when it is behind, and dies with it", async () => {
  const relay = makeRelay();
  const says: Parameters<typeof server>[0]["says"] = [
    {
      input: { data: { total: 1 }, html: "<p>Hi</p>", title: "Report" },
      tool: "make_page",
    },
    allow,
  ];
  const dir = await folder();
  const one = await started(server({ dir, relay: relay.ask, says }));
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const page = ask(one, botId);
    await say(one, botId, "Make a page", 2);
    const only = async () => (await page("list", null))[0] as PageInfo;
    const { id, shared } = await only();
    assert.equal(shared, null);

    const url = await page("share", id);
    assert.ok(relay.at(url)!.html.includes("<p>Hi</p>"));
    const edit = (total: number) =>
      says.push(
        { input: { data: { total }, page: id }, tool: "edit_page" },
        allow,
      );
    edit(2);
    await say(one, botId, "Refresh it", 3);
    assert.ok(relay.at(url)!.html.includes('{"total":2}'));
    assert.deepEqual((await only()).shared, { current: true, url });

    relay.down = true;
    edit(3);
    await say(one, botId, "Refresh it", 4);
    assert.deepEqual((await only()).shared, { current: false, url });
    // One that can't be taken back now still says it is shared.
    await assert.rejects(page("unshare", id), /can't be reached/);
    await assert.rejects(page("delete", id), /can't be reached/);
    assert.ok((await only()).shared);

    relay.down = false;
    assert.equal(await page("share", id), url);
    assert.ok(relay.at(url)!.html.includes('{"total":3}'));
    await page("unshare", id);
    assert.equal(relay.at(url), undefined);
    const again = await page("share", id);
    assert.notEqual(again, url);
    await page("delete", id);
    assert.equal(relay.at(again), undefined);
    assert.deepEqual(await page("list", null), []);
    await assert.rejects(page("frame", id), /gone/);

    // A deleted bot's links die with it, once the relay is reached, if only
    // after a restart.
    says.push(
      { input: { html: "<p>Last</p>", title: "Last" }, tool: "make_page" },
      allow,
    );
    await say(one, botId, "Make another", 6);
    const last = await page("share", (await only()).id);
    relay.down = true;
    await one.bots.handle({ botId, type: "bot.delete" });
    await one.bots.close();
    assert.ok(relay.at(last));
    relay.down = false;
    const next = await started(server({ dir, relay: relay.ask }));
    next.bots.tick();
    for (let tries = 0; relay.at(last) && tries < 100; tries += 1)
      await new Promise((done) => setTimeout(done, 5));
    assert.equal(relay.at(last), undefined);
    await next.bots.close();
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});

test("a page two servers share and change apart keeps one link, and one stopped stays so", async () => {
  const relay = makeRelay();
  const dirs = [await folder(), await folder()];
  const says: Parameters<typeof server>[0]["says"] = [
    { input: { html: "<p>Hi</p>", title: "Report" }, tool: "make_page" },
    allow,
  ];
  let linked = true;
  const all = new Map<string, Server>();
  for (const [at, hostId] of ["one", "two"].entries())
    all.set(
      hostId,
      server({
        dir: dirs[at]!,
        hostId,
        others: () =>
          new Map(linked ? [...all].filter(([id]) => id !== hostId) : []),
        relay: relay.ask,
        says,
      }),
    );
  const [one, two] = [all.get("one")!, all.get("two")!];
  const meet = async () => {
    linked = true;
    await one.replica.meet("two");
    await two.replica.meet("one");
    await new Promise((done) => setTimeout(done, 100));
  };
  try {
    await started(one);
    await started(two);
    const { id: botId } = await one.bots.handle(bot("Ada"));
    await say(one, botId, "Make a page", 2);
    const [here, there] = [ask(one, botId), ask(two, botId)];
    const [{ id }] = (await there("list", null)) as [PageInfo];

    // Shared on one while the other, which doesn't hear of it, renames it.
    linked = false;
    const url = await here("share", id);
    await there("rename", { page: id, title: "Renamed" });
    await meet();
    for (const at of [here, there]) {
      const [page] = await at("list", null);
      assert.equal(page!.title, "Renamed");
      assert.equal(page!.shared!.url, url);
    }

    // Stopped on one while the other changes it.
    linked = false;
    await here("unshare", id);
    await there("rename", { page: id, title: "Again" });
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(relay.shown(), 0);
    await meet();
    for (const at of [here, there])
      assert.equal((await at("list", null))[0]!.shared, null);
  } finally {
    await one.bots.close();
    await two.bots.close();
    for (const dir of dirs) await rm(dir, { force: true, recursive: true });
  }
});

test("comments go to the bot with the parts they are on", async () => {
  const asked: string[] = [];
  const dir = await folder();
  const one = await started(server({ asked, dir }));
  try {
    const { id: botId } = await one.bots.handle(bot("Ada"));
    const comment = {
      feature: "pages",
      on: "Chart under Growth",
      part: "At body > figure",
      text: "Use months",
    };
    await one.bots.handle({
      botId,
      comments: [comment],
      text: "",
      type: "bot.send",
      uploads: [],
    });
    const { messages } = await rested(one, botId, 1);
    assert.deepEqual(messages[0]!.comments, [comment]);
    assert.ok(
      asked[0]!.includes(
        "Chart under Growth: Use months\\n  (At body > figure)",
      ),
    );
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
});
