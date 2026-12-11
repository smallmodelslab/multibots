import type { TemplateCard as Shown } from "../../shared/features/templates";
import { CardAction, CardFrame } from "../bots/CardFrame";
import type { CardProps } from "../feature";
import { Contents } from "./Contents";
import { LinkRow } from "./LinkRow";

// What sharing a bot would show to anyone with its link, with what looks like
// it shouldn't; then where it is shared.
export default function TemplateCard({
  card: { choice, data, state },
  decide,
  deciding,
  hold,
}: CardProps<Shown>) {
  const { leaks = [], link, name, off, template, update } = data;
  if (state !== "waiting" || !template)
    return link && !off ? (
      <CardFrame head={update ? "Shared copy updated" : `${name} is shared`}>
        <LinkRow link={link} />
      </CardFrame>
    ) : (
      <CardFrame muted>
        {off
          ? `A copy of ${name} was shared. Its link no longer works.`
          : choice
            ? `Not ${update ? "updated" : "shared"}`
            : "A newer card asks this."}
      </CardFrame>
    );
  return (
    <CardFrame
      actions={
        <>
          <CardAction
            deciding={deciding}
            hold={hold}
            onClick={() => decide("cancel")}
            quiet
          >
            {update ? "Don't update" : "Don't share"}
          </CardAction>
          {leaks.length ? (
            <CardAction
              deciding={deciding}
              hold={hold}
              onClick={() => decide("check")}
              quiet
            >
              Check again
            </CardAction>
          ) : null}
          <CardAction
            deciding={deciding}
            hold={hold}
            onClick={() => decide("publish")}
          >
            {update ? "Update" : "Share"}
            {leaks.length ? " anyway" : ""}
          </CardAction>
        </>
      }
      head={
        update ? `Update the shared copy of ${name}` : `Share a copy of ${name}`
      }
    >
      <Contents template={template} />
      {leaks.length ? (
        <div className="template-leaks">
          <strong>Anyone with the link would see</strong>
          <ul>
            {leaks.map(({ excerpt, what, where }, index) => (
              <li key={index}>
                {what} in {where}: <code>{excerpt}</code>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="template-note">
          Anyone with the link sees all of this, so look for secrets first. The
          bot's conversation, memories, files, logins and computer stay yours.
        </p>
      )}
    </CardFrame>
  );
}
