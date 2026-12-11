import { PreviewCard } from "@base-ui/react/preview-card";
import { GlobeIcon } from "lucide-react";
import { useState } from "react";

import { library } from "./client";
import { CardFace } from "./Card";
import { placeOf } from "./links";

// What the page says it is, once it is known; nothing while it isn't, as the
// card says where the link goes itself.
const Page = ({ href }: { href: string }) => {
  const page = library.use("link", { url: href });
  const [failed, setFailed] = useState(false);
  if (!page?.title) return null;
  return (
    <PreviewCard.Portal>
      <PreviewCard.Positioner
        align="start"
        className="link-page-positioner"
        collisionPadding={8}
        sideOffset={8}
      >
        <PreviewCard.Popup className="link-page">
          {page.image && !failed ? (
            <img alt="" onError={() => setFailed(true)} src={page.image} />
          ) : null}
          <span className="link-page-words">
            <span className="link-page-title">{page.title}</span>
            {page.description ? (
              <span className="link-page-about">{page.description}</span>
            ) : null}
            <span className="link-page-url">{href}</span>
          </span>
        </PreviewCard.Popup>
      </PreviewCard.Positioner>
    </PreviewCard.Portal>
  );
};

// A link on a line of its own in a bot's message: it opens in the browser,
// and hovering it shows the page first.
export const LinkCard = ({ href, text }: { href: string; text: string }) => {
  const [open, setOpen] = useState(false);
  return (
    <PreviewCard.Root onOpenChange={setOpen} open={open}>
      <PreviewCard.Trigger
        className="result-card glow"
        delay={300}
        href={href}
        rel="noreferrer"
        target="_blank"
      >
        <CardFace
          about={placeOf(href)}
          mark={<GlobeIcon size={16} strokeWidth={1.5} />}
          name={text.includes("://") ? new URL(href).hostname : text || href}
        />
      </PreviewCard.Trigger>
      {open ? <Page href={href} /> : null}
    </PreviewCard.Root>
  );
};
