import { MoreHorizontal } from "lucide-react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import type { PageInfo } from "../../shared/features/pages";
import { showBeside, useBeside } from "../beside";
import { changeComments } from "../bots/comments";
import { Hint } from "../shell/Hint";
import { confirm } from "../ui/confirm";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu";
import { PageIcon } from "./PageIcon";
import { failed, isOn, openPage, pages, useHold, usePages } from "./pages";
import "./pages.css";

// A bot's pages over the files in its library, the one changed last first.
export default function PageRows({ bot }: { bot: Bot }) {
  const all = usePages(bot);
  const hold = useHold(bot);
  const beside = useBeside(bot.id);
  if (!all?.length) return null;
  const remove = async ({ id, shared, title }: PageInfo) => {
    if (
      !(await confirm({
        action: "Delete page",
        detail: shared ? "Its link stops working." : undefined,
        title: `Delete “${title}”?`,
      }))
    )
      return;
    await pages.call("delete", id, bot.id);
    changeComments(bot.id, (comments) =>
      comments.filter((comment) => !isOn(id, comment)),
    );
    if (beside?.feature === "pages" && beside.input === id)
      showBeside(bot.id, null);
  };
  return (
    <ul className="page-rows">
      {all.map((page) => (
        <li key={page.id}>
          <Hint label={hold}>
            <button
              aria-disabled={hold !== null}
              className="details-row glow"
              onClick={() => {
                if (hold === null) openPage(bot, page.id);
              }}
              type="button"
            >
              <PageIcon />
              <span className="page-row-title">{page.title}</span>
              {page.shared ? <span className="page-note">Shared</span> : null}
            </button>
          </Hint>
          <Menu>
            <Hint label="More actions">
              <MenuTrigger
                aria-label={`More actions for ${page.title}`}
                className="icon-button"
              >
                <MoreHorizontal aria-hidden="true" className="icon" size={16} />
              </MenuTrigger>
            </Hint>
            <MenuContent align="end">
              <Hint label={hold} side="left">
                <MenuItem
                  aria-disabled={hold !== null}
                  closeOnClick={hold === null}
                  onClick={() => {
                    if (hold === null) void remove(page).catch(failed);
                  }}
                  variant="destructive"
                >
                  Delete…
                </MenuItem>
              </Hint>
            </MenuContent>
          </Menu>
        </li>
      ))}
    </ul>
  );
}
