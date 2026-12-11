import { memo, useMemo, type ComponentType } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// Links open in the browser, never in the window.
const components: Components = {
  a: ({ children, href }) => (
    <a href={href} rel="noreferrer" target="_blank">
      {children}
    </a>
  ),
};

export type LinkLook = ComponentType<{ href: string; text: string }>;

// A link on a line of its own, as `Link` draws it.
const withLinks = (Link: LinkLook): Components => ({
  ...components,
  p: ({ children, node }) => {
    const [only, ...more] = node?.children ?? [];
    const link =
      !more.length && only?.type === "element" && only.tagName === "a"
        ? only
        : null;
    const href = String(link?.properties.href);
    return link && /^https?:/.test(href) && URL.canParse(href) ? (
      <Link
        href={href}
        text={link.children
          .map((child) => (child.type === "text" ? child.value : ""))
          .join("")}
      />
    ) : (
      <p>{children}</p>
    );
  },
});

const remarkPlugins = [remarkGfm];

// Parsing markdown is the most expensive thing the transcript does, so a
// finished block of text is only ever parsed once.
export const Markdown = memo(function Markdown({
  link,
  text,
}: {
  // Draws a link on a line of its own; without it, it is one like any other.
  link?: LinkLook;
  text: string;
}) {
  const drawn = useMemo(() => (link ? withLinks(link) : components), [link]);
  return (
    <div className="markdown">
      <ReactMarkdown components={drawn} remarkPlugins={remarkPlugins}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
