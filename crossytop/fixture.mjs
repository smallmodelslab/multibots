// Local OpenAI-compatible endpoint for the disposable integration profile.
import { writeFileSync } from "node:fs";

// Return real tool calls so the app sees the same routines, page and
// attachments a model creates in a normal conversation.
const replies = [
  [
    "reading list",
    "I saved the two books on lettering and a short piece on colour.",
  ],
  ["market list", "Lemons, basil and fresh pasta. You already have the rest."],
  [
    "train to",
    "Take the early train. That leaves an hour to walk to the gallery.",
  ],
  ["studio notes", "The new prints are ready to pick up on Thursday."],
  ["weekend run", "The canal loop is 6 km. Start at the footbridge."],
  ["first paragraph", "I tightened the opening and kept the last sentence."],
  [
    "mid-century",
    "I read your notes. Do you want to compare different countries or stay with one railway?",
  ],
  [
    "Swiss railway",
    "Try the station name, a platform number and an exit sign. Each has to work at a different distance.",
  ],
  [
    "field guide",
    "Your field guide is in the Library. I’ll send a photo prompt on Monday and a contact sheet on Friday.",
  ],
  [
    "Where should I start",
    "Start at the end of the platform. Take one wide shot with the station name in context, then walk closer until the lettering fills the frame.",
  ],
  [
    "same lens",
    "Yes. Keep the focal length fixed so the only thing changing is your distance from the sign.",
  ],
  [
    "what about colour",
    "Leave a strip of the platform in the frame. It’ll help you compare the sign against its surroundings. I’d also take one shot in the shade.",
  ],
  [
    "reference material",
    "I’d start with the [SBB Historic archive](https://www.sbbhistoric.ch/) and the [design collection](https://museum-gestaltung.ch/) in Zürich.",
  ],
];
const call = (name, args, index) => ({
  id: "fixture-" + index,
  type: "function",
  function: { name, arguments: JSON.stringify(args) },
});
const routine = (title, day, time, index) =>
  call(
    "set_routine",
    {
      title,
      instructions: title,
      enabled: true,
      triggers: [{ kind: "weekly", days: [day], time }],
    },
    index,
  );
const guide = [
  call(
    "make_page",
    {
      title: "Station lettering field guide",
      html: "<h1>Station lettering</h1><p>Keep the same lens for each pair.</p><ol><li>Station name</li><li>Platform number</li><li>Exit sign</li></ol>",
    },
    0,
  ),
  routine("Weekly photo prompt", "monday", "08:30", 1),
  routine("Friday contact sheet", "friday", "16:00", 2),
];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (request.method === "GET")
      return Response.json({ data: [{ id: "fixture" }] });
    if (new URL(request.url).pathname === "/v1/audio/transcriptions") {
      return Response.json({ text: "Dictated message" });
    }
    const input = await request.json();
    const last = input.messages?.findLast((row) => row.role === "user");
    const prompt = JSON.stringify(last?.content ?? "");
    // Deliver the reply while the reader is looking at an earlier message.
    if (prompt.includes("Any reference material?")) {
      const ready = Bun.file(process.argv[2] + "/reading-history");
      while (!(await ready.exists())) await Bun.sleep(30);
    }
    const tools =
      prompt.includes("field guide") &&
      input.messages.at(-1)?.role === "user" &&
      input.tools?.some((tool) => tool.function?.name === "set_routine");
    const reviewing =
      !input.tools?.length &&
      /"tool": "(make_page|set_routine)"\s*\}$/.test(last?.content);
    const content = reviewing
      ? JSON.stringify({ rule: null, verdict: "allow" })
      : (replies.findLast(([key]) => prompt.includes(key))?.[1] ?? "Got it.");
    const message = tools
      ? { role: "assistant", tool_calls: guide }
      : { role: "assistant", content };
    const finish = tools ? "tool_calls" : "stop";
    const common = { id: "answer", model: "fixture", created: 1 };
    if (input.stream) {
      const delta = tools
        ? {
            ...message,
            tool_calls: guide.map((entry, index) => ({ ...entry, index })),
          }
        : message;
      const frames = [delta, {}].map(
        (delta, index) =>
          "data: " +
          JSON.stringify({
            ...common,
            object: "chat.completion.chunk",
            choices: [
              { index: 0, delta, finish_reason: index ? finish : null },
            ],
          }) +
          "\n\n",
      );
      return new Response(frames.join("") + "data: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    }
    return Response.json({
      ...common,
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message,
          finish_reason: finish,
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
    });
  },
});
writeFileSync(
  process.argv[2] + "/own-models.json",
  JSON.stringify({
    models: {
      bots: [
        {
          id: "fixture",
          kind: "bots",
          model: "fixture",
          key: null,
          contextWindow: 128000,
          window: 128000,
          baseUrl: "http://127.0.0.1:" + server.port + "/v1",
        },
      ],
      voice: [
        {
          id: "fixture-voice",
          kind: "transcription",
          model: "fixture-voice",
          key: null,
          baseUrl: "http://127.0.0.1:" + server.port + "/v1",
        },
      ],
    },
  }),
  { flag: "wx" },
);
