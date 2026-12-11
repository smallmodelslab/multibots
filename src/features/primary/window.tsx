import { Star } from "lucide-react";
import { lazy, Suspense } from "react";

import type { BotMenuProps, SidebarProps, WindowFeature } from "../feature";
import { useBots } from "../data";
import { HoverCardLine } from "../shell/HoverCard";
import { MenuItem } from "../ui/menu";
import { ask, primary, useAsking } from "./asking";
import { SignedOutCard, SuggestedRoutineCard } from "./cards";
import "./primary.css";

const PrimaryDialog = lazy(() => import("./PrimaryDialog"));

const PrimaryMark = ({
  bot,
  inCard,
}: {
  bot: { id: string };
  inCard: boolean;
}) =>
  primary.use("get", null) !== bot.id ? null : inCard ? (
    <HoverCardLine>Primary bot</HoverCardLine>
  ) : (
    <Star
      aria-label="Primary bot"
      className="primary-mark"
      role="img"
      size={11}
    />
  );

const PrimaryMenu = ({ bot }: BotMenuProps) => {
  const id = primary.use("get", null);
  const bots = useBots();
  return id === bot.id ? (
    <MenuItem
      hold={bots && bots.length > 1 ? null : "You have no other bots yet"}
      onClick={() => ask("replace")}
    >
      Replace with different bot
    </MenuItem>
  ) : null;
};

// A row that introduces the primary bot, above the bots until one is picked.
const PrimarySidebar = ({ bots, onSelect, query }: SidebarProps) => {
  const id = primary.use("get", null);
  const asking = useAsking();
  // It opens once the bots are there, and closes once one is picked and while
  // the user searches for one.
  const open = Boolean(bots) && id === null && !query;
  return (
    <>
      <div className="primary-row" data-open={open} inert={!open}>
        <div>
          <button
            aria-haspopup="dialog"
            className="chat-row glow"
            onClick={() => ask("introduce")}
            type="button"
          >
            <span aria-hidden="true" className="primary-row-star">
              <Star size={16} strokeWidth={1.5} />
            </span>
            <span className="chat-row-text">
              <span className="chat-row-name">
                <span className="truncate">Choose your primary bot</span>
              </span>
              <span className="chat-row-preview">
                Your main point of contact
              </span>
            </span>
          </button>
        </div>
      </div>
      {asking && bots && id !== undefined ? (
        <Suspense>
          <PrimaryDialog
            asking={asking}
            bots={bots}
            onSelect={onSelect}
            primaryId={id}
          />
        </Suspense>
      ) : null}
    </>
  );
};

export const primaryWindow: WindowFeature = {
  cards: {
    "signed-out": SignedOutCard,
    "suggested-routine": SuggestedRoutineCard,
  },
  mark: PrimaryMark,
  menu: PrimaryMenu,
  name: "primary",
  sidebar: PrimarySidebar,
};
