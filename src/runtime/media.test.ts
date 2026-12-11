import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { OwnModel } from "./ownModels";
import { bot, folder, rested, server, started, type Said } from "./rig";

// Images and videos (./features/media.ts) as a run makes them, with the
// servers that make them played here.

const png = (width: number, height: number) => {
  const data = Buffer.alloc(64);
  data.writeUInt32BE(0x89504e47, 0);
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
};
const mp4 = (width: number, height: number) => {
  const data = Buffer.alloc(160);
  data.write("ftyp", 4);
  data.write("tkhd", 20);
  data.writeUInt16BE(width, 100);
  data.writeUInt16BE(height, 104);
  return data;
};

const model = (
  kind: "images" | "videos",
  baseUrl: string,
  name: string,
): OwnModel => ({
  baseUrl,
  contextWindow: null,
  id: name,
  key: "key",
  kind,
  model: name,
  window: null,
});

// What the review of a call that makes something answers
// (./features/approvals.ts).
const allow = JSON.stringify({ verdict: "allow" });

type Asked = { method: string; url: string; body: unknown };
const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});
// What answers for every server, with what each was asked in order.
const played = (answer: (asked: Asked) => Response) => {
  const all: Asked[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const { body } = init;
    const asked = {
      body:
        body instanceof FormData
          ? [...body].map(([name, value]) => [
              name,
              typeof value === "string" ? value : value.type,
            ])
          : body
            ? JSON.parse(String(body))
            : null,
      method: init.method ?? "GET",
      url,
    };
    all.push(asked);
    return answer(asked);
  }) as typeof fetch;
  return all;
};

// A bot told to make `says`, with an image the user attached at `attached`.
const run = async (
  says: Said[],
  makers: Partial<Record<"images" | "videos", OwnModel[]>> = {},
) => {
  const dir = await folder();
  const asked: string[] = [];
  const one = await started(server({ asked, dir, makers, says }));
  const { id } = await one.bots.handle({ ...bot("Ada") });
  await one.bots.handle({
    botId: id,
    text: "Please.",
    type: "bot.send",
    uploads: [
      {
        data: png(800, 600).toString("base64"),
        name: "cat.png",
        type: "image/png",
      },
    ],
  });
  return { asked, detail: () => rested(one, id, 1), id, one };
};

test("an image made after the user's is kept, and shown in the conversation", async () => {
  const all = played(() =>
    Response.json({ data: [{ b64_json: png(1184, 896).toString("base64") }] }),
  );
  const { asked, detail } = await run(
    [
      {
        input: {
          name: "Cat at sea.png",
          prompt: "The cat on a boat",
          references: ["attachments/cat.png"],
          shape: "4:3",
        },
        tool: "create_image",
      },
      allow,
      "Here.",
    ],
    { images: [model("images", "http://spark:8000/v1", "qwen-image")] },
  );
  const { files, messages } = await detail();
  const shown = messages.find((message) => message.files);
  assert.equal(shown?.text, "Image: images/Cat at sea.png");
  assert.deepEqual(shown?.files, [
    {
      height: 896,
      name: "Cat at sea.png",
      path: "images/Cat at sea.png",
      size: 64,
      type: "image/png",
      width: 1184,
    },
  ]);
  assert.ok(files.some(({ path }) => path === "images/Cat at sea.png"));
  assert.equal(all.length, 1);
  assert.equal(all[0]!.url, "http://spark:8000/v1/images/edits");
  assert.deepEqual(all[0]!.body, [
    ["model", "qwen-image"],
    ["n", "1"],
    ["prompt", "The cat on a boat"],
    ["response_format", "b64_json"],
    ["size", "1184x896"],
    ["image", "image/png"],
  ]);
  // It has no video model, and knows what it would take.
  assert.ok(!asked[0]!.includes("create_video"));
  assert.ok(asked[0]!.includes("You can't make videos"));
});

test("what content rules turn down goes to no other model, and what fails does", async () => {
  const makers = {
    images: [
      model("images", "http://first/v1", "first"),
      model("images", "http://second/v1", "second"),
    ],
  };
  const image = { name: "x", prompt: "x" };
  let all = played(() =>
    Response.json(
      { error: { code: "moderation_blocked", message: "Not that." } },
      { status: 400 },
    ),
  );
  const turned = await run(
    [{ input: image, tool: "create_image" }, allow],
    makers,
  );
  await turned.detail();
  assert.equal(all.length, 1);
  assert.ok(turned.asked[2]!.includes("content rules turned this down"));

  all = played(({ url }) =>
    url.startsWith("http://first/")
      ? new Response("", { status: 500 })
      : Response.json({ data: [{ b64_json: png(9, 9).toString("base64") }] }),
  );
  const made = await run(
    [{ input: image, tool: "create_image" }, allow],
    makers,
  );
  const { messages } = await made.detail();
  assert.equal(all.length, 2);
  assert.ok(messages.some(({ files }) => files));

  // A video is turned down once it is begun.
  all = played(({ method }) =>
    Response.json(
      method === "POST"
        ? { id: "job" }
        : { error: { code: "moderation_blocked" }, status: "failed" },
    ),
  );
  const films = await run([{ input: image, tool: "create_video" }, allow], {
    videos: [
      model("videos", "http://first/v1", "first"),
      model("videos", "http://second/v1", "second"),
    ],
  });
  await films.detail();
  assert.ok(all.every(({ url }) => url.startsWith("http://first/")));
  assert.ok(films.asked[2]!.includes("content rules turned this down"));
});

test("a video is waited for, between the images it starts and ends on", async () => {
  let looks = 0;
  const all = played(({ method, url }) =>
    method === "POST"
      ? Response.json({ request_id: "v1" })
      : url === "https://api.x.ai/v1/videos/v1"
        ? // One miss on the way.
          (looks += 1) === 1
          ? new Response("", { status: 502 })
          : Response.json({
              status: "done",
              video: { url: "https://vid.x.ai/v1.mp4" },
            })
        : new Response(new Uint8Array(mp4(848, 480))),
  );
  const { detail } = await run(
    [
      {
        input: {
          first_frame: "attachments/cat.png",
          last_frame: "attachments/cat.png",
          name: "Cat",
          prompt: "It purrs",
        },
        tool: "create_video",
      },
      allow,
    ],
    { videos: [model("videos", "https://api.x.ai/v1", "grok-imagine")] },
  );
  const { messages } = await detail();
  const [file] = messages.find((message) => message.files)!.files!;
  assert.equal(file!.path, "videos/Cat.mp4");
  assert.deepEqual(
    [file!.width, file!.height, file!.type],
    [848, 480, "video/mp4"],
  );
  const image = {
    url: `data:image/png;base64,${png(800, 600).toString("base64")}`,
  };
  assert.deepEqual(all[0]!.body, {
    duration: 6,
    image,
    last_frame: image,
    model: "grok-imagine",
    prompt: "It purrs",
    resolution: "480p",
  });
});

test("an open server's video takes a first frame, and one stopped is let go", async () => {
  const all = played(({ method, url }) =>
    method === "POST" && url.endsWith("/videos")
      ? Response.json({ id: "job", status: "queued" })
      : Response.json({ id: "job", status: "in_progress" }),
  );
  const { asked, id, one } = await run(
    [
      {
        input: {
          first_frame: "attachments/cat.png",
          name: "Cat",
          prompt: "It purrs",
        },
        tool: "create_video",
      },
      allow,
    ],
    { videos: [model("videos", "http://spark:8000/v1", "wan")] },
  );
  while (all.length < 2) await new Promise((wait) => setTimeout(wait, 50));
  await one.bots.handle({ botId: id, type: "bot.stop" });
  while (all.at(-1)!.method !== "DELETE")
    await new Promise((wait) => setTimeout(wait, 50));
  assert.equal(all.at(-1)!.url, "http://spark:8000/v1/videos/job");
  assert.deepEqual(all[0]!.body, [
    ["model", "wan"],
    ["prompt", "It purrs"],
    ["seconds", "6"],
    ["size", "640x480"],
    ["input_reference", "image/png"],
  ]);
  // It takes no last frame, so the bot isn't offered one.
  assert.ok(!asked[0]!.includes("last_frame"));
});
