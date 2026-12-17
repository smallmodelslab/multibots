import { Copy } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { sharedId, type Bot } from "@wrkrsh/multibots-runtime";
import { groupName, type GroupMessage } from "../../shared/features/groups";
import { previewOf, quoteOf } from "../../shared/preview";
import { BotAvatar } from "../bots/BotAvatar";
import { excerpt, Sent } from "../bots/Conversation";
import { FileCard } from "../bots/FileCard";
import { useReading } from "../bots/reading";
import { call, useBotDetail, useBots } from "../data";
import type { PaneProps } from "../feature";
import { Mentioned } from "../mentions/Mentioned";
import type { Mention } from "../mentions/useMentions";
import { ChatHead } from "../messages/ChatHead";
import { Markdown } from "../messages/Markdown";
import { QuoteBlock } from "../messages/MessageActions";
import {
  MessageGroup,
  StretchTime,
  stretchGapMs,
} from "../messages/MessageGroup";
import { useFiles } from "../messages/useFiles";
import { openBot, openPane } from "../open";
import { MessageCards } from "../slots";
import { Hint } from "../shell/Hint";
import { ModelNotice } from "../shell/ModelNotice";
import { ReplyIcon } from "../shell/icons";
import { GroupAvatar } from "./GroupAvatar";
import { GroupComposer, offers } from "./GroupComposer";
import {
  failed,
  groups,
  markSeen,
  membersOf,
  showPending,
  takeBack,
  takeFirst,
  writing,
} from "./groups";

// A message with what can be done with it over it while it is hovered: a
// reply, which goes to the bot that wrote it, and a copy.
const Acted = ({
  children,
  message,
  mine,
  onReply,
}: {
  children: ReactNode;
  message: GroupMessage;
  mine: boolean;
  onReply: () => void;
}) => (
  <div
    className={cn(
      "message-acted flex min-w-0 flex-col select-text",
      mine ? "max-w-[80%] items-end" : "max-w-[88%] items-start",
    )}
    data-message-id={message.id}
  >
    {children}
    {message.id.startsWith("pending-") ? null : (
      <div className={cn("message-bar-track", mine && "is-start")}>
        <div className="message-bar">
          <Hint label="Reply">
            <button
              aria-label="Reply"
              className="message-bar-button glow"
              onClick={onReply}
              type="button"
            >
              <ReplyIcon />
            </button>
          </Hint>
          {message.text ? (
            <Hint label="Copy text">
              <button
                aria-label="Copy text"
                className="message-bar-button glow"
                onClick={() =>
                  void navigator.clipboard.writeText(message.text).catch(failed)
                }
                type="button"
              >
                <Copy aria-hidden size={16} />
              </button>
            </Hint>
          ) : null}
        </div>
      </div>
    )}
  </div>
);

// The bot beside what it wrote, whose own conversation it opens.
// The cards a member's run for the group waits on, which its conversation
// shows too, under its picture.
const Asking = ({ bot, cards }: { bot: Bot; cards: string[] }) => {
  const detail = useBotDetail(bot.id);
  return (detail?.messages ?? []).flatMap((message) =>
    (message.cards ?? [])
      .filter(({ id }) => cards.includes(id))
      .map((card) => (
        <div className="message flex items-end gap-2" key={card.id}>
          <Writer bot={bot} />
          <div className="min-w-0 flex-1">
            <MessageCards bot={bot} cards={[card]} message={message} />
          </div>
        </div>
      )),
  );
};

const Writer = ({ bot }: { bot: Bot | undefined }) => (
  <span className="group-writer">
    {bot ? (
      <Hint label={`Open ${bot.name}`}>
        <button
          aria-label={`Open ${bot.name}`}
          onClick={() => openBot(bot.id)}
          type="button"
        >
          <BotAvatar bot={bot} size={26} />
        </button>
      </Hint>
    ) : null}
  </span>
);

const Bubble = ({
  bot,
  groupId,
  mentions,
  message,
  onReply,
  user,
}: {
  // The one that wrote it, while there is one.
  bot: Bot | undefined;
  groupId: string;
  mentions: Mention[];
  message: GroupMessage;
  onReply: () => void;
  user: string;
}) => {
  const { attachments, from, replyTo, role, text } = message;
  const files = attachments?.map((file) => (
    <FileCard bot={{ id: sharedId }} file={file} key={file.path || file.name} />
  ));
  return from ? (
    <div className="group-said">
      <span className="group-from">{bot?.name ?? from.name}</span>
      <div className="message flex items-end gap-2">
        <Writer bot={bot} />
        <Acted message={message} mine={false} onReply={onReply}>
          <div
            className={cn(
              "agent-bubble",
              role === "error" && "text-[var(--red)]",
            )}
          >
            {files}
            <Markdown text={text} />
          </div>
        </Acted>
        <Sent at={message.at} />
      </div>
    </div>
  ) : (
    <div className="message flex items-end justify-end gap-2">
      <Sent at={message.at} />
      <Acted message={message} mine onReply={onReply}>
        <div className="user-bubble">
          {replyTo ? (
            <QuoteBlock
              author={replyTo.from?.name ?? user}
              bot={{ id: groupId }}
              quote={{
                messageId: replyTo.messageId,
                role: replyTo.role,
                text: replyTo.text,
              }}
            />
          ) : null}
          {files}
          <Mentioned mentions={mentions} text={text} />
        </div>
      </Acted>
    </div>
  );
};

// What happened between messages: a bot handed one on, or they all stopped.
const Note = ({ message }: { message: GroupMessage }) => (
  <p className="group-note">
    {message.passed
      ? `${message.from?.name} passed this to ${message.passed.to.map(({ name }) => name).join(" and ")}${message.text ? `: ${message.text}` : ""}`
      : message.text}
  </p>
);
const isNote = ({ from, passed, role }: GroupMessage) =>
  Boolean(passed) || (role === "error" && !from);

// A group's conversation: its bots floating over the top, opening its
// details, what they and the user said, and the composer.
export const GroupChat = ({
  groupId,
  onOpenDetails,
  onPlace,
  state,
}: {
  groupId: string;
  onOpenDetails: () => void;
} & Pick<PaneProps, "onPlace" | "state">) => {
  const opened = groups.use("get", { groupId });
  const failure = groups.useFailure("get", { groupId });
  const listed = groups.use("list", null)?.find(({ id }) => id === groupId);
  const bots = useBots();
  const files = useFiles();
  const field = useRef<HTMLTextAreaElement>(null);
  // Kept for the window's session, as what is written is.
  const replyingKey = `openbots.replying.group.${groupId}`;
  const [replied, setRepliedState] = useState<GroupMessage | null>(() =>
    JSON.parse(sessionStorage.getItem(replyingKey) ?? "null"),
  );
  const setReplied = (next: GroupMessage | null) => {
    if (next) sessionStorage.setItem(replyingKey, JSON.stringify(next));
    else sessionStorage.removeItem(replyingKey);
    setRepliedState(next);
  };
  const { content, from, onScroll, scroller, to, toNewest } = useReading(
    groupId,
    opened?.messages,
  );
  const gone = opened === null;
  useEffect(() => {
    if (gone) onPlace();
  }, [gone, onPlace]);
  const group = opened?.group ?? listed;
  // On screen while the window has the user's attention, it is seen.
  useEffect(() => {
    if (!group) return;
    const see = () => document.hasFocus() && markSeen(group);
    see();
    window.addEventListener("focus", see);
    return () => window.removeEventListener("focus", see);
  }, [group]);

  const all = bots ?? [];
  const members = group ? membersOf(group, all) : [];
  const name = group && bots ? groupName(group, bots) : null;
  const mentions = offers(members);
  const busy = writing(groupId, all);
  const drawn = opened?.messages.slice(from, to ?? undefined) ?? [];
  const entries = drawn.map((message, index, messages) => ({
    at: message.at,
    message,
    sender: isNote(message) ? null : (message.from?.botId ?? "user"),
    stamp: message.at - (messages[index - 1]?.at ?? 0) > stretchGapMs,
  }));
  const selfServer = state.hosts.some((host) => host.self && host.server);
  const offline =
    state.cloud !== "offline" &&
    !state.hosts.some((host) => host.server && host.model);

  return (
    <section className="pane" {...files.dropTarget}>
      {name !== null ? (
        <Hint label={`${name}'s details`} side="bottom">
          <button
            aria-label={`${name}'s details`}
            className="profile-float"
            onClick={onOpenDetails}
            type="button"
          >
            <ChatHead
              avatar={<GroupAvatar bots={members} size={40} />}
              name={name}
              opens
            />
          </button>
        </Hint>
      ) : null}
      <div
        className="conversation-scroll is-below-profile min-h-0 flex-1 overflow-y-auto"
        onScroll={onScroll}
        ref={scroller}
      >
        <div
          className="mx-auto flex max-w-[760px] flex-col gap-2.5 px-6 pt-(--head-room) pb-6 select-text"
          ref={content}
        >
          {entries.map((entry, index) => (
            <div className="contents" key={entry.message.id}>
              {entry.stamp ? <StretchTime at={entry.at} /> : null}
              {entry.sender === null ? (
                <Note message={entry.message} />
              ) : (
                <MessageGroup
                  message={entry}
                  next={entries[index + 1]}
                  previous={entries[index - 1]}
                  side={entry.sender === "user" ? "end" : "start"}
                >
                  <Bubble
                    bot={all.find(({ id }) => id === entry.sender)}
                    groupId={groupId}
                    mentions={mentions}
                    message={entry.message}
                    onReply={() => {
                      setReplied(entry.message);
                      field.current?.focus();
                    }}
                    user={state.user}
                  />
                </MessageGroup>
              )}
            </div>
          ))}
          {(to === null ? members : []).flatMap((bot) =>
            (bot.asking ?? [])
              .filter(({ on }) => on === `groups:${groupId}`)
              .map(({ cards }) => (
                <Asking bot={bot} cards={cards} key={`${bot.id} ${cards[0]}`} />
              )),
          )}
          {(to === null ? busy : []).map((bot) => (
            <div className="message flex items-end gap-2" key={bot.id}>
              <Writer bot={bot} />
              <Hint label={`${bot.name}: ${bot.working}`}>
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
          ))}
        </div>
      </div>
      {opened === undefined && failure ? (
        <p className="conversation-notice">
          Couldn't load this chat: {failure}{" "}
          <button
            onClick={() => void groups.refresh("get", { groupId })}
            type="button"
          >
            Try again
          </button>
        </p>
      ) : null}
      {offline ? (
        <ModelNotice
          message={
            selfServer
              ? "Sign in to ChatGPT or Grok so they can answer."
              : "Sign in to ChatGPT or Grok on a server so they can answer."
          }
          onSettings={selfServer ? () => openPane("settings") : undefined}
        />
      ) : null}
      <GroupComposer
        chips={
          replied
            ? [
                {
                  detail: excerpt(previewOf(quoteOf(replied))),
                  key: replied.id,
                  name: `Replying to ${replied.from?.name ?? state.user}`,
                  onRemove: () => setReplied(null),
                },
              ]
            : []
        }
        draft={`group.${groupId}`}
        fieldRef={field}
        files={files}
        first={opened ? () => takeFirst(groupId) : undefined}
        hold={
          bots && group && !members.length
            ? "This group's bots were deleted: add some in its details"
            : null
        }
        members={members}
        onSend={async ({ files: sending, text }, uploads) => {
          setReplied(null);
          // Where it shows.
          if (to !== null) toNewest();
          showPending(groupId, {
            at: Date.now(),
            id: `pending-${Date.now()}`,
            role: "user",
            text,
            ...(sending.length && {
              attachments: sending.map((file) => ({
                name: file.name,
                path: "",
                size: file.size,
                type: file.type,
              })),
            }),
            ...(replied && {
              replyTo: {
                from: replied.from,
                messageId: replied.id,
                role: replied.role,
                text: quoteOf(replied),
              },
            }),
          });
          try {
            await groups.call("send", {
              groupId,
              replyTo: replied?.id,
              text,
              uploads: await uploads(),
            });
          } catch (error) {
            takeBack(groupId);
            // Unless they reply to another since.
            if (replied && !sessionStorage.getItem(replyingKey))
              setReplied(replied);
            throw error;
          }
        }}
        onStop={
          busy.length
            ? () => {
                for (const { id } of busy)
                  call({ botId: id, type: "bot.stop" }).catch(failed);
              }
            : null
        }
        placeholder={name === null ? "" : `Message ${name}`}
      />
    </section>
  );
};
