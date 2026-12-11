import { useEffect, useRef, useState } from "react";

import { can, cardHold, type Host } from "@wrkrsh/multibots-runtime";
import { cn } from "@/lib/utils";
import { hearsName } from "../../shared/voice";
import { useVoiceChat } from "../bots/voiceChat";
import { bridge, useAppState } from "../data";
import type { ComposerProps } from "../feature";
import { Hint } from "../shell/Hint";
import { MicrophoneIcon } from "../shell/icons";
import { Spinner } from "../ui/spinner";
import { dictate } from "./dictation";
import { pausePlaying } from "./player";
import "./voice.css";

const mac = bridge.platform === "darwin";
// Held longer than this, the keys dictate only while they are.
const heldMs = 400;

// Why the user can't dictate to a bot on this server; null when they can.
const holdOf = (host: Host | undefined) =>
  host?.cloud
    ? "Dictation runs on your computers: pick one under Runs on in its details"
    : host && !can(host, hearsName)
      ? `Dictation needs a ChatGPT sign-in or a transcription model on ${host.name}: add one there in Settings`
      : null;

// Turns what the user says into text in the composer: pressed, or with
// Cmd/Ctrl+D in it, until pressed again, or for as long as the keys are held.
export const DictateButton = ({
  bot,
  field,
  host,
  sent,
  write,
}: ComposerProps) => {
  const hosts = useAppState()?.hosts ?? [];
  const chat = useVoiceChat();
  const [listening, setListening] = useState(false);
  // How many dictations still have words on their way.
  const [writing, setWriting] = useState(0);
  const session = useRef<ReturnType<typeof dictate> | null>(null);
  const last = useRef(Promise.resolve());
  const button = useRef<HTMLButtonElement>(null);
  const latest = useRef(write);
  latest.current = write;
  const hold =
    cardHold("voice", bot, hosts) ??
    holdOf(host) ??
    (chat ? "Hang up to dictate" : null);

  const stop = () => session.current?.stop();
  const start = () => {
    if (hold || session.current) return;
    pausePlaying();
    setListening(true);
    setWriting((count) => count + 1);
    const began = dictate(bot.id, {
      after: last.current,
      onEnd: () => {
        session.current = null;
        setListening(false);
      },
      onLevel: (level) =>
        button.current?.style.setProperty(
          "--level",
          Math.min(1, level * 6).toFixed(2),
        ),
      write: (words) => latest.current(words),
    });
    session.current = began;
    last.current = began.done;
    void began.done.then(() => setWriting((count) => count - 1));
  };
  const toggle = () => (session.current ? stop() : start());

  // A message sent, a voice chat begun, its server gone or the conversation
  // left ends it; what was said is still written.
  useEffect(() => stop, [sent, hold]);

  const keys = useRef({ start, stop });
  keys.current = { start, stop };
  useEffect(() => {
    const element = field.current;
    if (!element) return;
    let pressed = 0;
    // macOS says nothing of a key let go while Command is down, so letting go
    // of either ends it.
    const released = ({ key }: KeyboardEvent) => {
      if (!pressed || !["d", "meta", "control"].includes(key.toLowerCase()))
        return;
      if (Date.now() - pressed > heldMs) keys.current.stop();
      pressed = 0;
    };
    const left = () => {
      if (pressed) keys.current.stop();
      pressed = 0;
    };
    const down = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "d" ||
        !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      if (session.current) keys.current.stop();
      else {
        keys.current.start();
        pressed = Date.now();
      }
    };
    element.addEventListener("keydown", down);
    window.addEventListener("keyup", released);
    window.addEventListener("blur", left);
    return () => {
      element.removeEventListener("keydown", down);
      window.removeEventListener("keyup", released);
      window.removeEventListener("blur", left);
    };
  }, [field]);

  // The chat's own microphone button takes its place.
  if (chat?.botId === bot.id) return null;
  const label = listening ? "Stop voice input" : "Start voice input";
  return (
    <Hint
      label={
        hold ?? (writing && !listening ? "Writing down what you said" : label)
      }
      shortcut={hold ? undefined : mac ? "⌘D" : "Ctrl+D"}
    >
      <button
        aria-disabled={hold !== null || undefined}
        aria-label={label}
        aria-pressed={listening}
        className={cn("icon-button dictate", listening && "is-listening")}
        onClick={toggle}
        ref={button}
        type="button"
      >
        <Spinner spinning={writing > 0 && !listening} />
        {listening ? (
          <span aria-hidden="true" className="dictate-levels">
            <span />
            <span />
            <span />
            <span />
          </span>
        ) : (
          <MicrophoneIcon />
        )}
      </button>
    </Hint>
  );
};
