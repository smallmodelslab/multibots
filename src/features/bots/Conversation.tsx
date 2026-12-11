import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { flushSync } from "react-dom";

import { bytes, cn } from "@/lib/utils";
import {
  commentsText,
  type Attachment,
  type Bot,
  type BotDetail,
  type Host,
  type Message,
} from "@wrkrsh/multibots-runtime";
import {
  botKey,
  bridge,
  call,
  messageOf,
  patch,
  refresh,
  useAppState,
  useBotDetail,
} from "../data";
import { upload } from "../files";
import { ChatHead } from "../messages/ChatHead";
import { previewOf } from "../../shared/preview";
import { Markdown } from "../messages/Markdown";
import { Mentioned } from "../mentions/Mentioned";
import { useMentions, type Mention } from "../mentions/useMentions";
import { BotHead } from "../messages/BotHead";
import {
  ForwardedBlock,
  MessageActions,
  messageElement,
  QuoteBlock,
  Reactions,
  textOf,
} from "../messages/MessageActions";
import {
  MessageGroup,
  StretchTime,
  stretchGapMs,
} from "../messages/MessageGroup";
import { useFiles } from "../messages/useFiles";
import { messageShown, pointAt, useMessageAsked } from "../open";
import { Composer } from "../shell/Composer";
import { Hint } from "../shell/Hint";
import {
  HangUpIcon,
  MicrophoneIcon,
  MicrophoneOffIcon,
  PaperclipIcon,
  VoiceIcon,
} from "../shell/icons";
import { toastError } from "../shell/Toasts";
import { BotAvatar } from "./BotAvatar";
import {
  ComposerButtons,
  ConversationBars,
  FeatureBotCorner,
  MessageCards,
  useOffered,
  WorkingOn,
  type ListedBot,
} from "../slots";
import { useComposing } from "./composing";
import { DraftCard } from "./DraftCard";
import { botColor } from "./colors";
import { changeComments, useComments } from "./comments";
import { cue, useAvatarListening, useAvatarTalking } from "./avatars";
import {
  keepReplying,
  keepWritten,
  replyingTo,
  useComposed,
  useWritten,
  writtenTo,
  type Draft,
} from "../compose";
import {
  endVoiceChat,
  muteVoiceChat,
  startVoiceChat,
  useVoiceChat,
  type VoiceChat,
} from "./voiceChat";

// A file the user sent, as a card that opens it from the bot's folder.
export const SentFile = ({
  bot,
  file,
}: {
  bot: Pick<Bot, "id">;
  file: Attachment;
}) => (
  <button
    className="context-card sent-file glow"
    disabled={!file.path}
    onClick={() =>
      bridge
        .openFile(bot.id, file.path)
        .catch((error: unknown) => toastError(messageOf(error)))
    }
    type="button"
  >
    <span aria-hidden="true" className="context-icon">
      <PaperclipIcon />
    </span>
    <span className="sent-file-name">{file.name}</span>
    <span className="sent-file-size">{bytes(file.size)}</span>
  </button>
);

// What the composer shows of the message replied to or edited.
export const excerpt = (text: string) =>
  text.length > 80 ? `${text.slice(0, 80)}…` : text;

// When a message was sent, beside it while it is hovered.
export const Sent = ({ at }: { at: number }) => (
  <time className="message-time" dateTime={new Date(at).toISOString()}>
    {new Date(at).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    })}
  </time>
);

// Who wrote a message, by its role.
type AuthorOf = (role: Message["role"]) => string;

// The user's own words in a message: none in one sent with comments alone,
// whose text says them.
const wordsOf = ({ comments, text }: Message) =>
  comments && text === commentsText(comments) ? "" : text;

const Bubble = ({
  authorOf,
  bot,
  mentions,
  message,
  onEdit,
  onReply,
}: {
  authorOf: AuthorOf;
  bot: Bot;
  mentions: Mention[];
  message: Message;
  onEdit: () => void;
  onReply: () => void;
}) => {
  // What another of the user's bots sent is its own, not the user's.
  const mine = message.role === "user" && !message.from;
  const author = message.from?.name ?? authorOf(message.role);
  const files = message.attachments?.map((file) => (
    <SentFile bot={bot} file={file} key={file.path || file.name} />
  ));
  const bubble = mine ? (
    <div className="user-bubble">
      {message.replyTo ? (
        <QuoteBlock
          author={message.replyTo.from ?? authorOf(message.replyTo.role)}
          quote={message.replyTo}
        />
      ) : null}
      {files}
      <Mentioned mentions={mentions} text={wordsOf(message)} />
      {message.comments?.map(({ on, text }, index) => (
        <div className="message-comment" key={index}>
          <span className="message-quote-author">{on}</span>
          <span className="message-forwarded-text">{text}</span>
        </div>
      ))}
      {message.forwarded ? (
        <ForwardedBlock forwarded={message.forwarded} />
      ) : null}
    </div>
  ) : message.draft ? (
    <DraftCard bot={bot} draft={message.draft} message={message} />
  ) : message.cards?.length ? (
    <MessageCards bot={bot} cards={message.cards} message={message} />
  ) : (
    <div
      className={cn(
        "agent-bubble",
        message.role === "error" && "text-[var(--red)]",
      )}
    >
      <BotHead message={message} />
      {files}
      <Markdown text={message.text} />
    </div>
  );
  // One still on its way to the bot's computer has nothing to act on yet.
  const acted = message.id.startsWith("pending-") ? (
    bubble
  ) : (
    <MessageActions
      author={author}
      bot={bot}
      className={cn(
        "flex min-w-0 flex-col",
        mine ? "max-w-[80%] items-end" : "max-w-[88%] items-start",
      )}
      message={message}
      onEdit={onEdit}
      onReply={onReply}
      side={mine ? "start" : "end"}
    >
      {bubble}
      <Reactions align={mine ? "end" : "start"} bot={bot} message={message} />
    </MessageActions>
  );
  return mine ? (
    <div className="message flex flex-col items-end">
      <div className="flex w-full items-end justify-end gap-2">
        <Sent at={message.at} />
        {acted}
      </div>
      {message.edited ? <span className="message-note">Edited</span> : null}
    </div>
  ) : (
    <div className="message flex items-end gap-2">
      {acted}
      <Sent at={message.at} />
    </div>
  );
};

// The voice chat's controls in the composer: one to start it, then ones to
// mute and to hang up.
const VoiceControls = ({
  bot,
  chat,
  none,
  voice,
}: {
  bot: Bot;
  chat: VoiceChat | null;
  // Why it has none, when it can't be given one by signing in.
  none: string | null;
  // What its computer's voice chats run on, when its bots can answer.
  voice: NonNullable<Host["voice"]>["kind"] | null;
}) =>
  chat ? (
    <>
      <Hint label={chat.muted ? "Unmute" : "Mute"}>
        <button
          aria-label={chat.muted ? "Unmute" : "Mute"}
          className="icon-button"
          onClick={() => muteVoiceChat(!chat.muted)}
          type="button"
        >
          {chat.muted ? <MicrophoneOffIcon /> : <MicrophoneIcon />}
        </button>
      </Hint>
      <Hint label="Hang up">
        <button
          aria-label="Hang up"
          className="icon-button voice-hang-up"
          onClick={endVoiceChat}
          type="button"
        >
          <HangUpIcon />
        </button>
      </Hint>
    </>
  ) : (
    <Hint
      label={
        none ??
        (voice
          ? "Start voice chat"
          : "Voice chats need a ChatGPT sign-in, or transcription and speech models, on its server: add them there in Settings")
      }
    >
      <button
        aria-disabled={!voice || undefined}
        aria-label="Start voice chat"
        className="icon-button"
        onClick={() => voice && void startVoiceChat(bot, voice)}
        type="button"
      >
        <VoiceIcon />
      </button>
    </Hint>
  );

// Keeps a chat at its newest message while the reader is there, whatever
// makes it taller, and opens each chat at its end.
export const useStickToEnd = (key: string) => {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => {
    const element = scroller.current!;
    atEnd.current = true;
    element.scrollTop = element.scrollHeight;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, [key]);
  // Only going up leaves the end: what comes there, before it is gone to,
  // doesn't.
  const top = useRef(0);
  const onScroll = () => {
    const { clientHeight, scrollHeight, scrollTop } = scroller.current!;
    atEnd.current =
      scrollHeight - scrollTop - clientHeight < 48 ||
      (atEnd.current && scrollTop >= top.current);
    top.current = scrollTop;
  };
  // Goes elsewhere in the chat, which what loads meanwhile doesn't undo.
  const leaveEnd = useCallback(() => {
    atEnd.current = false;
  }, []);
  return { content, leaveEnd, onScroll, scroller };
};

// A bot's conversation: the bot floating over its top, opening its details,
// its messages, and the composer.
export const Conversation = ({
  bot,
  host,
  onOpenDetails,
  onSettings,
  other,
}: {
  bot: Bot;
  host: Host | undefined;
  onOpenDetails: () => void;
  onSettings: () => void;
  // It as its feature lists it, for one of a feature's own.
  other: ListedBot | undefined;
}) => {
  const { id } = bot;
  const detail = useBotDetail(bot.id);
  const user = useAppState()?.user ?? "You";
  const authorOf: AuthorOf = (role) => (role === "user" ? user : bot.name);
  const text = useWritten(id);
  const setText = (next: string) => keepWritten(id, next);
  // Replying to a message, or editing one of the user's own, puts the caret
  // in the composer.
  const [draft, setDraftState] = useState<Draft>(() => replyingTo(id));
  const setDraft = (next: Draft) => {
    keepReplying(id, next);
    setDraftState(next);
  };
  const textarea = useRef<HTMLTextAreaElement>(null);
  // A feature's own bot hands nothing to the user's others.
  const others = useOffered(bot);
  const offered = other ? [] : others;
  const mentions = useMentions(textarea, text, offered);
  const writeOn = () =>
    requestAnimationFrame(() => {
      const field = textarea.current;
      if (!field) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  // What else in the window has the user write, before what they had.
  useComposed(id, (start) => {
    if (draft?.mode === "edit") setDraft(null);
    const had = draft?.mode === "edit" ? "" : text.trim();
    setText(had ? `${start}\n\n${had}` : start);
    writeOn();
  });
  // Words a feature writes for the user go where their caret is, over what is
  // selected, or, once they left the conversation, after what they wrote.
  const write = (words: string) => {
    const field = textarea.current;
    const all = writtenTo(id);
    const before = all.slice(0, field?.selectionStart);
    const after = field ? all.slice(field.selectionEnd) : "";
    const put = `${before}${/\S$/.test(before) ? " " : ""}${words}`;
    // At once, for the next words, which go where these leave the caret.
    flushSync(() => setText(`${put}${/^\S/.test(after) ? " " : ""}${after}`));
    field?.setSelectionRange(put.length, put.length);
  };
  const [sent, setSent] = useState(0);
  const clearDraft = () => {
    if (draft?.mode === "edit") setText("");
    setDraft(null);
  };
  const { addFiles, chips, dropping, dropTarget, files, setFiles } = useFiles();
  // What they said of parts of what the bot made, going out with it too.
  const comments = useComments(id);
  const working = Boolean(bot.working);
  const voice = useVoiceChat();
  const chat = voice?.botId === bot.id ? voice : null;
  // The voice chat lives in the conversation: leaving it hangs up.
  useEffect(() => endVoiceChat, []);
  useAvatarListening(bot.id, Boolean(text.trim()) || files.length > 0);
  useAvatarTalking(bot, working || Boolean(chat?.speaking));
  const { content, leaveEnd, onScroll, scroller } = useStickToEnd(id);
  // A message opened from elsewhere, such as a search, once it is here.
  const asked = useMessageAsked(id);
  const loaded = detail?.messages;
  useEffect(() => {
    const element = asked && loaded ? messageElement(asked) : null;
    if (!element) return;
    leaveEnd();
    pointAt(element);
    messageShown();
  }, [asked, leaveEnd, loaded]);

  const send = () => {
    if (other?.hold) return;
    const body = text.trim();
    if (draft?.mode === "edit") {
      const edited = draft;
      if (!body) return;
      setSent(sent + 1);
      setText("");
      setDraft(null);
      call({
        botId: bot.id,
        messageId: edited.message.id,
        text: body,
        type: "message.edit",
      }).catch((error: unknown) => {
        setText(body);
        setDraft(edited);
        toastError(messageOf(error));
      });
      return;
    }
    const sending = files;
    const said = comments;
    if (!body && !sending.length && !said.length) return;
    const commented = said.map(({ key: _key, ...comment }) => comment);
    const replied = draft?.message;
    setSent(sent + 1);
    setText("");
    setFiles([]);
    setDraft(null);
    changeComments(id, () => []);
    cue(bot.id, "told");
    const pending: Message = {
      at: Date.now(),
      id: `pending-${Date.now()}`,
      role: "user",
      text: body || commentsText(commented),
      ...(commented.length ? { comments: commented } : {}),
      ...(replied
        ? {
            replyTo: {
              messageId: replied.id,
              role: replied.role,
              from: replied.from?.name,
              text: textOf(replied),
            },
          }
        : {}),
      ...(sending.length
        ? {
            attachments: sending.map((file) => ({
              name: file.name,
              path: "",
              size: file.size,
              type: file.type,
            })),
          }
        : {}),
    };
    patch<BotDetail | null>(botKey(bot.id), (current) =>
      current
        ? { ...current, messages: [...current.messages, pending] }
        : current,
    );
    Promise.all(sending.map(upload))
      .then((uploads) =>
        call({
          botId: bot.id,
          ...(commented.length ? { comments: commented } : {}),
          replyTo: replied?.id,
          text: body,
          type: "bot.send",
          uploads,
        }),
      )
      .catch((error: unknown) => {
        refresh(botKey(bot.id));
        setText(body);
        setFiles(sending);
        changeComments(id, (since) => [...said, ...since]);
        if (replied) setDraft({ message: replied, mode: "reply" });
        toastError(messageOf(error));
      });
  };
  useComposing({
    add: (added) => {
      setText(text.trim() ? `${text.trimEnd()}\n\n${added}` : added);
      writeOn();
    },
    focus: writeOn,
    send,
  });

  const messages = detail?.messages ?? [];
  const entries = messages.map((message, index) => ({
    at: message.at,
    message,
    // What another bot sent, or was sent, stands apart from what this bot
    // and the user say to each other.
    sender: message.from
      ? `from:${message.from.botId}`
      : message.to
        ? `to:${message.to.botId}`
        : message.role === "user"
          ? "user"
          : "bot",
    stamp: message.at - (messages[index - 1]?.at ?? 0) > stretchGapMs,
  }));
  // Another server with a model runs what the bot is sent, though not in
  // a voice chat, which stays with its server, nor for a bot the user keeps
  // on one.
  const state = useAppState();
  const offline =
    host &&
    !host.model &&
    (bot.call ||
      bot.runsOn?.id === host.id ||
      // Without one, it waits for Multibots Cloud, which says so.
      (state?.cloud !== "offline" &&
        !state?.hosts.some((each) => each.server && each.model)));

  return (
    <section
      className="pane bot-conversation"
      {...dropTarget}
      style={
        {
          "--bot-color": botColor(bot.hue),
          "--bot-hue": bot.hue,
        } as CSSProperties
      }
    >
      <Hint label={`${bot.name}'s details`} side="bottom">
        <button
          aria-label={`${bot.name}'s details`}
          className="profile-float"
          onClick={onOpenDetails}
          type="button"
        >
          <ChatHead
            avatar={<BotAvatar bot={bot} size={40} />}
            name={bot.name}
            opens
          />
        </button>
      </Hint>
      {other ? <FeatureBotCorner bot={other} /> : null}
      <ConversationBars
        bot={bot}
        detail={detail ?? undefined}
        messages={content}
      />
      <div
        className="conversation-scroll is-below-profile min-h-0 flex-1 overflow-y-auto"
        onScroll={onScroll}
        ref={scroller}
      >
        <div
          className="mx-auto flex max-w-[760px] flex-col gap-2.5 px-6 pt-(--head-room) pb-6 select-text"
          ref={content}
        >
          {detail && !entries.length && !detail.recap && !other?.hold ? (
            <div className="pt-24 text-center text-muted-foreground">
              Say hello to {bot.name}.
            </div>
          ) : null}
          {entries.map((entry, index) => (
            <div className="contents" key={entry.message.id}>
              {entry.stamp ? <StretchTime at={entry.at} /> : null}
              <MessageGroup
                message={entry}
                next={entries[index + 1]}
                previous={entries[index - 1]}
                side={entry.sender === "user" ? "end" : "start"}
              >
                <Bubble
                  authorOf={authorOf}
                  bot={bot}
                  mentions={offered}
                  message={entry.message}
                  onEdit={() => {
                    setDraft({ message: entry.message, mode: "edit" });
                    setText(wordsOf(entry.message));
                    writeOn();
                  }}
                  onReply={() => {
                    setDraft({ message: entry.message, mode: "reply" });
                    writeOn();
                  }}
                />
              </MessageGroup>
            </div>
          ))}
          {working && bot.workingOn ? (
            <WorkingOn bot={bot} />
          ) : working ? (
            <div className="message flex items-end gap-2">
              <Hint label={bot.working ?? ""}>
                <div
                  aria-label={`${bot.name} is working`}
                  className="agent-bubble typing"
                  role="status"
                >
                  <span />
                  <span />
                  <span />
                </div>
              </Hint>
            </div>
          ) : null}
          {detail?.recap ? <p className="recap">{detail.recap}</p> : null}
        </div>
      </div>
      {offline ? (
        <p className="conversation-notice">
          {host.self ? (
            <button onClick={onSettings} type="button">
              Sign in to ChatGPT
            </button>
          ) : (
            `Sign in to ChatGPT on ${host.name}`
          )}{" "}
          so {bot.name} can answer.
        </p>
      ) : null}
      {other?.hold ? <p className="conversation-notice">{other.hold}</p> : null}
      {mentions.picker}
      <Composer
        autoFocus
        canSend={
          !other?.hold &&
          (Boolean(text.trim()) ||
            (draft?.mode !== "edit" &&
              (files.length > 0 || comments.length > 0)))
        }
        chips={[
          ...(draft
            ? [
                {
                  detail: excerpt(previewOf(textOf(draft.message))),
                  key: `${draft.mode}:${draft.message.id}`,
                  name:
                    draft.mode === "reply"
                      ? `Replying to ${draft.message.from?.name ?? authorOf(draft.message.role)}`
                      : "Editing",
                  onRemove: clearDraft,
                },
              ]
            : []),
          ...comments.map(({ key, on, text: said }) => ({
            detail: excerpt(said),
            key,
            name: on,
            onRemove: () =>
              changeComments(id, (all) =>
                all.filter((other) => other.key !== key),
              ),
          })),
          ...chips,
        ]}
        dropping={dropping}
        label={`Message ${bot.name}`}
        onFiles={addFiles}
        onKeyDown={mentions.onKeyDown}
        onSend={send}
        onStop={
          working
            ? () => {
                cue(bot.id, "stopped");
                call({ botId: bot.id, type: "bot.stop" }).catch(
                  (error: unknown) => toastError(messageOf(error)),
                );
              }
            : null
        }
        onText={(next) => {
          setText(next);
          mentions.onText();
        }}
        placeholder={
          chat
            ? chat.live
              ? `Talking with ${bot.name}`
              : "Connecting…"
            : `Message ${bot.name}`
        }
        stopLabel={`Stop ${bot.name}`}
        text={text}
        textareaRef={textarea}
        trailing={
          <>
            <ComposerButtons
              bot={bot}
              field={textarea}
              host={host}
              sent={sent}
              write={write}
            />
            <VoiceControls
              bot={bot}
              chat={chat}
              none={
                other?.parts.voice ??
                (host?.cloud
                  ? "Voice chats run on your computers: pick one under Runs on in its details"
                  : null)
              }
              voice={(host?.model && host.voice?.kind) || null}
            />
          </>
        }
      />
    </section>
  );
};
