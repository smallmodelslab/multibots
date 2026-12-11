import type { PageCard as Shown } from "../../shared/features/pages";
import { useBotDetail } from "../data";
import type { CardProps } from "../feature";
import { Hint } from "../shell/Hint";
import { PageIcon } from "./PageIcon";
import { openPage, useHold, useIsOpen, usePages } from "./pages";
import "./pages.css";

// A page in the conversation, which opens it. Each change to it shows
// another, so one before says that a later one is below.
export default function PageCard({ bot, card, message }: CardProps<Shown>) {
  const hold = useHold(bot);
  const all = usePages(bot);
  const open = useIsOpen(bot, card.data.page);
  const messages = useBotDetail(bot.id)?.messages ?? [];
  const page = all?.find(({ id }) => id === card.data.page);
  const why = hold ?? (all && !page ? "This page was deleted." : null);
  const updated = messages
    .slice(messages.findIndex(({ id }) => id === message.id) + 1)
    .some(({ cards }) =>
      cards?.some(
        ({ data, kind }) =>
          kind === "page" && (data as Shown).page === card.data.page,
      ),
    );
  return (
    <Hint label={why}>
      <button
        aria-disabled={why !== null}
        aria-pressed={open}
        className="agent-bubble card page-card glow"
        onClick={() => {
          if (why === null) openPage(bot, card.data.page);
        }}
        type="button"
      >
        <PageIcon />
        <span className="page-card-title">
          {page?.title ?? card.data.title}
        </span>
        {updated ? <span className="page-note">Updated below</span> : null}
      </button>
    </Hint>
  );
}
