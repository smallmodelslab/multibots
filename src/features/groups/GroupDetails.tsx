import { groupName, groupSize } from "../../shared/features/groups";
import { BotAvatar } from "../bots/BotAvatar";
import { useField } from "../bots/Details";
import { Section } from "../bots/Section";
import { useBots } from "../data";
import type { PaneProps } from "../feature";
import { openBot } from "../open";
import { Failure } from "../shell/Failure";
import { Hint } from "../shell/Hint";
import { CloseIcon } from "../shell/icons";
import { Button } from "../ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu";
import { GroupAvatar } from "./GroupAvatar";
import { change, groups, membersOf } from "./groups";

// A group's panel beside its chat, as a bot has one: its name, and its bots.
export default function GroupDetails({
  onClose,
  place,
}: PaneProps & { onClose: () => void }) {
  const groupId = place!;
  const group = groups.use("get", { groupId })?.group;
  const failure = groups.useFailure("get", { groupId });
  const bots = useBots();
  const name = useField(group?.name ?? "", (value) =>
    change(groupId, { name: value.trim() }),
  );
  const members = group && bots ? membersOf(group, bots) : [];
  const ids = members.map(({ id }) => id);
  const others = (bots ?? []).filter(({ id }) => !ids.includes(id));
  const addHold =
    members.length >= groupSize.most
      ? `A group has ${groupSize.most} bots at most`
      : others.length
        ? null
        : "All your bots are here";
  const fewest = members.length <= groupSize.least;
  return (
    <aside className="details">
      <div className="details-top">
        <Hint label="Close" side="bottom">
          <button
            aria-label="Close"
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <CloseIcon />
          </button>
        </Hint>
      </div>
      {group && bots ? (
        <div className="details-scroll">
          <header className="flex flex-col items-center gap-3">
            <GroupAvatar bots={members} size={72} />
            <input
              {...name}
              aria-label="Name"
              className="details-name"
              maxLength={60}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              placeholder={groupName({ ...group, name: null }, bots)}
              spellCheck={false}
            />
          </header>
          <Section title="Bots">
            <div className="group-members">
              {members.map((bot) => (
                <div className="group-member hover-actions" key={bot.id}>
                  <button
                    className="details-row glow"
                    onClick={() => openBot(bot.id)}
                    type="button"
                  >
                    <BotAvatar bot={bot} size={26} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{bot.name}</span>
                      {bot.instructions ? (
                        <span className="truncate text-muted-foreground">
                          {bot.instructions}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <Hint
                    label={
                      fewest
                        ? "A group keeps two bots: add another first"
                        : `Remove ${bot.name}`
                    }
                  >
                    <button
                      aria-disabled={fewest || undefined}
                      aria-label={`Remove ${bot.name}`}
                      className="icon-button hover-action"
                      onClick={() =>
                        !fewest &&
                        change(groupId, {
                          members: ids.filter((id) => id !== bot.id),
                        })
                      }
                      type="button"
                    >
                      <CloseIcon />
                    </button>
                  </Hint>
                </div>
              ))}
            </div>
            <Menu>
              <Hint label={addHold}>
                <MenuTrigger
                  disabled={addHold !== null}
                  render={
                    <Button
                      className="self-start"
                      focusableWhenDisabled
                      size="sm"
                      variant="outline"
                    />
                  }
                >
                  Add a bot
                </MenuTrigger>
              </Hint>
              <MenuContent>
                {others.map((bot) => (
                  <MenuItem
                    key={bot.id}
                    onClick={() =>
                      change(groupId, { members: [...ids, bot.id] })
                    }
                  >
                    <BotAvatar bot={bot} size={16} />
                    <span className="truncate">{bot.name}</span>
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          </Section>
        </div>
      ) : failure ? (
        <div className="details-scroll">
          <Failure
            message={failure}
            onRetry={() => groups.refresh("get", { groupId })}
          />
        </div>
      ) : null}
    </aside>
  );
}
