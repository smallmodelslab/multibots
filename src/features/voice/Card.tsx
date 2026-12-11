import { ChevronDown, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  clock,
  type ChatCard,
  type MemoCard,
} from "../../shared/features/voice";
import type { VoiceTurn } from "../../shared/voice";
import { useVoiceChat } from "../bots/voiceChat";
import { messageOf } from "../data";
import type { CardProps } from "../feature";
import { Hint } from "../shell/Hint";
import { VoiceIcon } from "../shell/icons";
import { Spinner } from "../ui/spinner";
import { toastError } from "../shell/Toasts";
import { call, useDictating } from "./dictation";
import { createPlayer, type Playing } from "./player";
import "./voice.css";

// A card one line high that opens on its transcript.
const Opening = ({
  children,
  hold,
  loading = false,
  onOpen,
  open,
  row,
}: {
  children: ReactNode;
  hold?: string | null;
  loading?: boolean;
  onOpen: (open: boolean) => void;
  open: boolean;
  row: ReactNode;
}) => {
  const label = open ? "Hide transcript" : "Show transcript";
  return (
    <div className="agent-bubble voice-card">
      <div className="voice-row">
        {row}
        <Hint label={hold ?? label}>
          <button
            aria-disabled={Boolean(hold) || undefined}
            aria-expanded={open}
            aria-label={label}
            className="voice-open glow"
            onClick={() => !hold && onOpen(!open)}
            type="button"
          >
            <span className="voice-open-name">Transcript</span>
            <Spinner className="size-3.5" spinning={loading} />
            <ChevronDown aria-hidden size={14} strokeWidth={1.5} />
          </button>
        </Hint>
      </div>
      <div className="voice-transcript" inert={!open}>
        <div>
          <div className="voice-words-box">{children}</div>
        </div>
      </div>
    </div>
  );
};

// How loud the memo is along it, the part that played over the rest.
const Levels = ({ levels }: { levels: number[] | null }) => {
  const bars = (levels ?? Array.from({ length: 48 }, () => 0.2))
    .map((level, index) => {
      const height = 3 + level * 17;
      return `M${1 + index * 4} ${12 - height / 2}v${height}`;
    })
    .join("");
  return (
    <svg
      aria-hidden="true"
      className="voice-levels"
      height="24"
      viewBox="0 0 190 24"
      width="190"
    >
      <path d={bars} />
      <path className="voice-played" d={bars} />
    </svg>
  );
};

// A voice memo the bot sent: play and pause, and its transcript.
export const Memo = ({ bot, card, hold }: CardProps<MemoCard>) => {
  const { id, levels, seconds, text } = card.data;
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<Playing>("stopped");
  const row = useRef<HTMLDivElement>(null);
  const [player] = useState(() =>
    createPlayer({
      load: () => call("memo", { id }, bot.id),
      onPlayed: (share) =>
        row.current?.style.setProperty("--played", share.toFixed(4)),
      onState: setState,
    }),
  );
  // Leaving the conversation stops it, and a voice chat pauses it.
  useEffect(() => player.stop, [player]);
  const talking = useVoiceChat() !== null;
  useEffect(() => {
    if (talking && (state === "playing" || state === "loading")) player.pause();
  }, [talking, state, player]);

  const on = state === "playing" || state === "loading";
  const label = on ? "Pause voice memo" : "Play voice memo";
  // The microphone would hear it as the user.
  const dictating = useDictating();
  const held =
    hold ??
    (on
      ? null
      : talking
        ? "Hang up to play the voice memo"
        : dictating
          ? "Stop voice input to play the voice memo"
          : null);
  return (
    <Opening
      onOpen={setOpen}
      open={open}
      row={
        <div className="voice-memo" ref={row}>
          <Hint label={held ?? label}>
            <button
              aria-disabled={held !== null || undefined}
              aria-label={label}
              className="voice-play glow glow-fill"
              onClick={() => (on ? player.pause() : !held && player.play())}
              type="button"
            >
              <Spinner spinning={state === "loading"} />
              {on ? (
                <Pause aria-hidden fill="currentColor" size={14} />
              ) : (
                <Play aria-hidden fill="currentColor" size={14} />
              )}
            </button>
          </Hint>
          <Levels levels={levels} />
          {seconds === null ? null : (
            <span className="voice-length">{clock(seconds)}</span>
          )}
        </div>
      }
    >
      <p className="voice-words">{text}</p>
    </Opening>
  );
};

// What a voice chat leaves: its length, opening on what was said, had once
// the user first opens it.
export const VoiceChat = ({ bot, card, hold }: CardProps<ChatCard>) => {
  const { id, seconds } = card.data;
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<VoiceTurn[] | null>(null);
  const [loading, setLoading] = useState(false);
  const onOpen = async (next: boolean) => {
    if (loading) return;
    if (next && !turns) {
      setLoading(true);
      try {
        setTurns(await call("chat", { id }, bot.id));
      } catch (error) {
        toastError(messageOf(error));
        return;
      } finally {
        setLoading(false);
      }
    }
    setOpen(next);
  };
  return (
    <Opening
      hold={open || turns ? null : hold}
      loading={loading}
      onOpen={(next) => void onOpen(next)}
      open={open}
      row={
        <div className="voice-chat">
          <VoiceIcon />
          Voice chat
          <span className="voice-length">{clock(seconds)}</span>
        </div>
      }
    >
      {turns?.map(({ role, text }, index) => (
        <p className="voice-words" key={index}>
          <span className="voice-speaker">
            {role === "user" ? "You" : bot.name}
          </span>
          {text}
        </p>
      ))}
    </Opening>
  );
};
