import { useEffect, useRef, useState, type RefObject } from "react";

import type { Bot, Upload } from "@wrkrsh/multibots-runtime";
import { everyone } from "../../shared/features/groups";
import { BotAvatar } from "../bots/BotAvatar";
import { useFeatureHold } from "../data";
import { upload } from "../files";
import { useMentions, type Mention } from "../mentions/useMentions";
import type { useFiles } from "../messages/useFiles";
import { Composer, type ComposerChip } from "../shell/Composer";
import { failed, type Outgoing } from "./groups";
import { GroupAvatar } from "./GroupAvatar";

// What `@` offers in a group: its bots, and all of them at once.
export const offers = (members: Bot[]): Mention[] => [
  ...members.map((bot) => ({
    detail: bot.instructions,
    icon: <BotAvatar bot={bot} size={18} />,
    key: bot.id,
    name: bot.name,
  })),
  {
    detail: "Every bot here",
    icon: <GroupAvatar bots={members} size={18} />,
    key: everyone,
    name: everyone,
  },
];

// Writes to a group. What isn't sent yet is kept for the window's session
// under `draft`, and comes back when sending it fails.
export const GroupComposer = ({
  autoFocus = true,
  chips = [],
  draft,
  fieldRef,
  files: outgoing,
  first,
  hold = null,
  members,
  onSend,
  onStop = null,
  placeholder,
}: {
  autoFocus?: boolean;
  chips?: ComposerChip[];
  draft: string;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  files: ReturnType<typeof useFiles>;
  // Gives what was written before this opened, to send once it is here.
  first?: () => Outgoing | undefined;
  // Why nothing goes out yet; null when it does.
  hold?: string | null;
  members: Bot[];
  onSend: (
    message: Outgoing,
    uploads: () => Promise<Upload[]>,
  ) => Promise<unknown>;
  onStop?: (() => void) | null;
  placeholder: string;
}) => {
  const key = `openbots.draft.${draft}`;
  const [text, setTextState] = useState(
    () => sessionStorage.getItem(key) ?? "",
  );
  const setText = (next: string) => {
    if (next) sessionStorage.setItem(key, next);
    else sessionStorage.removeItem(key);
    setTextState(next);
  };
  const own = useRef<HTMLTextAreaElement>(null);
  const textarea = fieldRef ?? own;
  const mentions = useMentions(textarea, text, offers(members));
  const { addFiles, files, setFiles } = outgoing;
  const held = useFeatureHold("groups") ?? hold;
  const canSend = !held && (Boolean(text.trim()) || files.length > 0);
  // One that fails goes back before what was written since.
  const deliver = (message: Outgoing) =>
    onSend(message, () => Promise.all(message.files.map(upload))).catch(
      (error: unknown) => {
        const since = sessionStorage.getItem(key) ?? "";
        setText([message.text, since].filter(Boolean).join("\n\n"));
        setFiles((current) => [...message.files, ...current]);
        failed(error);
      },
    );
  const send = () => {
    if (!canSend) return;
    setText("");
    setFiles([]);
    void deliver({ files, text: text.trim() });
  };
  // It gives it once, so this may ask each time.
  useEffect(() => {
    const message = first?.();
    if (message) void deliver(message);
  });
  return (
    <>
      {held && text ? <p className="conversation-notice">{held}</p> : null}
      {mentions.picker}
      <Composer
        autoFocus={autoFocus}
        canSend={canSend}
        chips={[...chips, ...outgoing.chips]}
        dropping={outgoing.dropping}
        label={held ?? placeholder}
        onFiles={addFiles}
        onKeyDown={mentions.onKeyDown}
        onSend={send}
        onStop={onStop}
        onText={(next) => {
          setText(next);
          mentions.onText();
        }}
        placeholder={held ?? placeholder}
        stopLabel="Stop the bots"
        text={text}
        textareaRef={textarea}
      />
    </>
  );
};
