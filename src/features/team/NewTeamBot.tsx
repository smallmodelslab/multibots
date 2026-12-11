import { useState } from "react";

import { NewBotDialog } from "../bots/NewBotDialog";
import { useAppState, useBots } from "../data";
import type { DialogProps } from "../feature";
import { Input } from "../ui/input";
import { listed, team } from "./teams";
import "./team.css";

// A new team bot, made as any new bot is, and then what it runs on: an invite
// to Multibots Cloud, and the key everyone's chats with it are paid with.
export const NewTeamBot = ({
  finalFocus,
  onOpenChange,
  onSelect,
  open,
}: DialogProps) => {
  // As long as a name in a team may be.
  const owner = useAppState()?.user.trim().slice(0, 40) || "Owner";
  const hues = (useBots() ?? []).map(({ hue }) => hue);
  const [invite, setInvite] = useState("");
  const [key, setKey] = useState("");
  return (
    <NewBotDialog
      finalFocus={finalFocus}
      hues={hues}
      maker={{
        make: async (bot) =>
          listed(
            await team.call("create", {
              bot,
              invite: invite.trim(),
              key: key.trim(),
              owner,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            }),
          ),
        ready: Boolean(invite.trim() && key.trim()),
        step: (
          <div className="team-hosting">
            <Input
              aria-label="Multibots Cloud invite code"
              autoComplete="off"
              autoFocus
              onChange={(event) => setInvite(event.currentTarget.value)}
              placeholder="Multibots Cloud invite code"
              spellCheck={false}
              value={invite}
            />
            <Input
              aria-label="Anthropic API key"
              autoComplete="off"
              onChange={(event) => setKey(event.currentTarget.value)}
              placeholder="Anthropic API key"
              type="password"
              value={key}
            />
            <p>Everyone's chats use your key.</p>
          </div>
        ),
      }}
      onMultibot={(id) => {
        setInvite("");
        setKey("");
        onSelect({ id });
      }}
      onOpenChange={onOpenChange}
      open={open}
      title="New team bot"
    />
  );
};
