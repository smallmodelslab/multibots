import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

import type { Card } from "@wrkrsh/multibots-runtime";
import type { ChatCard, MemoCard } from "../../shared/features/voice";
import { hearingRate, wav } from "../../shared/hearing";
import { kept, voice } from "./voice";
import type { OwnModels, SpeechModel } from "../ownModels";
import { bot, folder, rested, server, started, type Said } from "../rig";
import { serverVoice } from "../voice";

// Voice memos, dictation and what a voice chat leaves, on a server of
// ../rig.ts whose transcription and speech models are a stub's.

// A second of a tone that grows, with the head a server writes while it has
// yet to know how long it will speak.
const spoken = () => {
  const tone = Buffer.from(
    wav(
      Float32Array.from(
        { length: hearingRate },
        (_, at) => (Math.sin(at / 8) * at) / hearingRate,
      ),
    ),
  );
  tone.writeUInt32LE(0xffffffff, 4);
  tone.writeUInt32LE(0xffffffff, 40);
  return tone;
};

const asked: { path: string; body: string }[] = [];
const stub = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks).toString();
    asked.push({ body, path: request.url! });
    if (request.url === "/audio/speech")
      response.setHeader("content-type", "audio/wav").end(spoken());
    else response.end(JSON.stringify({ text: " What's the weather? " }));
  });
});
before(() => new Promise<void>((done) => stub.listen(0, "127.0.0.1", done)));
after(() => stub.close());

const spokenModels = (): ReturnType<OwnModels["spoken"]> => {
  const saved = {
    baseUrl: `http://127.0.0.1:${(stub.address() as AddressInfo).port}`,
    contextWindow: null,
    id: "stub",
    key: null,
    model: "stub",
    window: null,
  };
  const speech: SpeechModel = {
    ...saved,
    defaultVoice: "ada",
    kind: "speech",
    voices: ["ada", "bob"],
  };
  return {
    chatgptFirst: true,
    speech: [speech],
    transcription: [{ ...saved, kind: "transcription" }],
  };
};
const signedOut = {
  state: () => ({ email: null, pending: null, signedIn: false }),
  transcribe: () => Promise.reject(new Error("Signed out.")),
};

const withVoice = async (
  says: Said[],
  act: (
    one: Awaited<ReturnType<typeof started>>,
    botId: string,
    told: string[],
  ) => Promise<void>,
  hasVoice = true,
) => {
  const dir = await folder();
  const told: string[] = [];
  const one = await started(
    server({
      asked: told,
      dir,
      features: [voice],
      own: {
        voice: () => {
          const { speech, transcription } = spokenModels();
          return [{ kind: "own", speech, transcription }];
        },
      },
      says,
      ...(hasVoice && {
        voice: serverVoice(signedOut, { spoken: spokenModels }),
      }),
    }),
  );
  try {
    const { id } = await one.bots.handle(bot("Ada"));
    await act(one, id, told);
  } finally {
    await one.bots.close();
    await rm(dir, { force: true, recursive: true });
  }
};

const heard = Buffer.from(wav(new Float32Array(hearingRate))).toString(
  "base64",
);

test("a bot answers with a voice memo, its sound had once it is played", () =>
  withVoice(
    [{ input: { text: "It's *sunny*." }, tool: "send_voice_memo" }, ""],
    async (one, botId) => {
      await one.bots.handle({
        botId,
        text: "Tell me the weather",
        type: "bot.send",
        uploads: [],
      });
      const { bot: shown, messages } = await rested(one, botId, 1);
      const [message] = messages.filter(({ role }) => role === "bot");
      const card = message!.cards![0] as Card<MemoCard>;
      // It asks nothing of the user, so the bot doesn't wait for them.
      assert.equal(card.state, "done");
      assert.equal(shown.waiting, undefined);
      assert.equal(message!.text, "Voice memo: It's *sunny*.");
      assert.equal(card.data.seconds, 1);
      assert.equal(card.data.levels!.length, 48);
      assert.ok(card.data.levels![0]! < 0.1 && card.data.levels!.at(-1) === 1);
      const said = JSON.parse(
        asked.find(({ path }) => path === "/audio/speech")!.body,
      ) as { input: string; voice: string };
      assert.deepEqual([said.input, said.voice], ["It's sunny.", "ada"]);

      const clip = (await one.bots.handle({
        botId,
        feature: "voice",
        input: { id: card.data.id },
        name: "memo",
        type: "feature",
      })) as { audio: string; type: string };
      const sound = Buffer.from(clip.audio, "base64");
      assert.equal(sound.readUInt32LE(40), sound.length - 44);
      await assert.rejects(
        one.bots.handle({
          botId,
          feature: "voice",
          input: { id: "../../bot" },
          name: "memo",
          type: "feature",
        }),
      );
    },
  ));

test("with no speech model, the bot is told what a voice memo takes", () =>
  withVoice(
    [{ input: { text: "Hello" }, tool: "send_voice_memo" }, "I can't yet."],
    async (one, botId, told) => {
      await one.bots.handle({
        botId,
        text: "Send me a voice memo",
        type: "bot.send",
        uploads: [],
      });
      const { messages } = await rested(one, botId, 1);
      assert.equal(messages.at(-1)!.text, "I can't yet.");
      assert.ok(told.at(-1)!.includes("Voice memos take a speech model"));
    },
    false,
  ));

test("what the user dictates is written down, by ChatGPT's when it is first", async () => {
  await withVoice([], async (one, botId) => {
    assert.equal(
      await one.bots.handle({
        botId,
        feature: "voice",
        input: { audio: heard },
        name: "transcribe",
        type: "feature",
      }),
      "What's the weather?",
    );
  });
  const signedIn = {
    state: () => ({ email: null, pending: null, signedIn: true }),
    transcribe: async () => "From ChatGPT",
  };
  const hearing = (chatgptFirst: boolean) =>
    serverVoice(signedIn, {
      spoken: () => ({ ...spokenModels(), chatgptFirst }),
    }).transcribe(Buffer.from(heard, "base64"));
  assert.equal(await hearing(true), "From ChatGPT");
  assert.equal(await hearing(false), "What's the weather?");
});

test("a voice chat leaves its length and what was said in it", () =>
  withVoice(["Sunny, all day."], async (one, botId) => {
    const call = async () => {
      const { callId } = await one.bots.handle({
        botId,
        sdp: null,
        type: "voice.start",
      });
      return {
        callId,
        stop: () => one.bots.handle({ botId, callId, type: "voice.stop" }),
      };
    };
    const { callId, stop } = await call();
    const listened = one.bots.handle({ botId, callId, type: "voice.listen" });
    await one.bots.handle({
      audio: heard,
      botId,
      callId,
      type: "voice.hear",
    });
    assert.ok((await listened).clip);
    await stop();
    const { messages } = await rested(one, botId, 2);
    const card = messages.at(-1)!.cards![0] as Card<ChatCard>;
    assert.equal(messages.at(-1)!.text, "Voice chat, 0:00");
    assert.deepEqual(
      await one.bots.handle({
        botId,
        feature: "voice",
        input: { id: card.data.id },
        name: "chat",
        type: "feature",
      }),
      [
        { role: "user", text: "What's the weather?" },
        { role: "bot", text: "Sunny, all day." },
      ],
    );

    // One in which nothing was said leaves nothing.
    await (await call()).stop();
    await one.bots.exclusive(botId, async () => {});
    const after = await one.bots.handle({ botId, type: "bot.get" });
    assert.equal(after!.messages.length, messages.length);
  }));

test("a memo's sound is kept no larger than a voice takes", () => {
  // Two seconds at 44.1 kHz, as a server that doesn't know its length.
  const tone = Buffer.from(
    wav(
      Float32Array.from({ length: 88_200 }, (_, at) => Math.sin(at / 20)),
      44_100,
    ),
  );
  tone.writeUInt32LE(0xffffffff, 40);
  const { audio, seconds } = kept(tone);
  assert.equal(seconds, 2);
  assert.equal(audio.readUInt32LE(24), 22_050);
  assert.equal(audio.readUInt32LE(40), 88_200);
  assert.equal(audio.length, 44 + 88_200);

  const other = Buffer.from("ID3 something");
  assert.deepEqual(kept(other), {
    audio: other,
    levels: null,
    seconds: null,
  });
});
