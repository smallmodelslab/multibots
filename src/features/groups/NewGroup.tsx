import { Combobox } from "@base-ui/react/combobox";
import { useRef, useState } from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import { groupSize } from "../../shared/features/groups";
import { BotAvatar } from "../bots/BotAvatar";
import { useBots } from "../data";
import type { PaneProps } from "../feature";
import { useFiles } from "../messages/useFiles";
import { CloseIcon } from "../shell/icons";
import { GroupComposer } from "./GroupComposer";
import { begin, groups } from "./groups";

const { least, most } = groupSize;

// Starts a group: who it is to, then its first message, which makes it
// and goes out as it opens.
export const NewGroup = ({ onPlace }: Pick<PaneProps, "onPlace">) => {
  const bots = useBots();
  const [picked, setPicked] = useState<string[]>([]);
  const files = useFiles();
  const field = useRef<HTMLTextAreaElement>(null);
  const to = useRef<HTMLDivElement>(null);
  if (!bots) return null;
  const members = picked.flatMap(
    (id) => bots.find((bot) => bot.id === id) ?? [],
  );
  const full = members.length >= most;
  const few = members.length < least;
  return (
    <section className="pane new-group" {...files.dropTarget}>
      <Combobox.Root
        autoHighlight
        defaultOpen
        isItemEqualToValue={(a: Bot, b: Bot) => a.id === b.id}
        items={bots}
        itemToStringLabel={(bot: Bot) => bot.name}
        multiple
        onValueChange={(next: Bot[]) => setPicked(next.map(({ id }) => id))}
        value={members}
      >
        <Combobox.Chips className="new-group-to" ref={to}>
          <span className="new-group-label">To:</span>
          {members.map((bot) => (
            <Combobox.Chip
              aria-label={bot.name}
              className="new-group-chip"
              key={bot.id}
            >
              <BotAvatar bot={bot} size={18} />
              <span className="truncate">{bot.name}</span>
              <Combobox.ChipRemove
                aria-label={`Remove ${bot.name}`}
                className="new-group-chip-remove"
              >
                <CloseIcon />
              </Combobox.ChipRemove>
            </Combobox.Chip>
          ))}
          <Combobox.Input
            aria-label="Bots to add"
            autoFocus
            className="new-group-input"
            onKeyDown={(event) => {
              // Done picking: on to the message.
              if (event.key === "Tab" && !event.shiftKey && !few) {
                event.preventDefault();
                field.current?.focus();
              }
            }}
            placeholder={
              members.length ? "" : `${least} to ${most} of your bots`
            }
          />
        </Combobox.Chips>
        <Combobox.Portal>
          <Combobox.Positioner
            align="start"
            alignOffset={14}
            anchor={to}
            className="isolate z-50"
            sideOffset={4}
          >
            <Combobox.Popup className="mention-picker">
              {full ? (
                <p className="new-group-note">
                  A group has {most} bots at most.
                </p>
              ) : null}
              <Combobox.Empty className="new-group-empty">
                No bots by that name
              </Combobox.Empty>
              <Combobox.List>
                {(bot: Bot) => (
                  <Combobox.Item
                    className="mention-option new-group-option glow"
                    disabled={full && !picked.includes(bot.id)}
                    key={bot.id}
                    value={bot}
                  >
                    <BotAvatar bot={bot} size={18} />
                    <span className="mention-name">{bot.name}</span>
                    <span className="mention-detail">{bot.instructions}</span>
                    <Combobox.ItemIndicator className="new-group-picked">
                      ✓
                    </Combobox.ItemIndicator>
                  </Combobox.Item>
                )}
              </Combobox.List>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
      <div className="flex-1" />
      <GroupComposer
        autoFocus={false}
        draft="group"
        fieldRef={field}
        files={files}
        hold={
          bots.length < least
            ? "A group takes two bots: make another first"
            : few
              ? "Add two bots or more to write to them"
              : null
        }
        members={members}
        onSend={async (message) => {
          const group = await groups.call("create", { members: picked });
          begin(group, message);
          onPlace(group.id);
        }}
        placeholder="Message the group"
      />
    </section>
  );
};
