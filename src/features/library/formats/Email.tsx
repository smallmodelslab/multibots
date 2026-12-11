import PostalMime, { type Address } from "postal-mime";

import { bytes } from "@/lib/utils";
import { Unreadable } from "./bytes";
import { useFile, type ViewProps } from "./file";
import { closable, dataUrl, framed } from "./frame";
import { TextBlocks } from "./Text";

const people = (addresses: Address[] | undefined) =>
  (addresses ?? [])
    .flatMap((each) => each.group ?? [each])
    .map(({ address, name }) => (name ? `${name} <${address}>` : address))
    .join(", ");

async function parse(file: ArrayBuffer) {
  const email = await PostalMime.parse(file, {
    attachmentEncoding: "arraybuffer",
  });
  if (!email.from && !email.subject && !email.to)
    throw new Unreadable("This file can’t be read as an email.");
  const pictures = new Map<string, string>();
  for (const { content, contentId, mimeType } of email.attachments)
    if (contentId && mimeType.startsWith("image/"))
      pictures.set(
        contentId.replace(/^<|>$/g, ""),
        await dataUrl(mimeType, new Uint8Array(content as ArrayBuffer)),
      );
  const date = new Date(email.date ?? "");
  return {
    attachments: email.attachments
      .filter((each) => !each.related)
      .map(
        ({ content, filename, mimeType }) =>
          `${filename ?? mimeType} (${bytes((content as ArrayBuffer).byteLength)})`,
      )
      .join(", "),
    cc: people(email.cc),
    date: Number.isNaN(date.getTime())
      ? email.date
      : date.toLocaleString(undefined, {
          dateStyle: "long",
          timeStyle: "short",
        }),
    from: people(email.from && [email.from]),
    html:
      email.html &&
      framed(email.html, "body { margin: 8px 20px 20px; }", pictures),
    subject: email.subject,
    text: email.text ?? "",
    to: people(email.to),
  };
}

export default function Email(props: ViewProps) {
  const email = useFile(props, parse);
  if (!email) return null;
  const details = [
    ["From", email.from],
    ["To", email.to],
    ["Cc", email.cc],
    ["Date", email.date],
    ["Attached", email.attachments],
  ].filter(([, value]) => value);
  return (
    <div className="preview-email">
      <header>
        <h1>{email.subject || "No subject"}</h1>
        <dl>
          {details.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </header>
      {email.html ? (
        <iframe
          className="preview-frame"
          onLoad={({ currentTarget }) =>
            closable(currentTarget.contentDocument!)
          }
          // Without scripts, so that nothing in it can reach the window.
          sandbox="allow-popups allow-same-origin"
          srcDoc={email.html}
          title={email.subject || "Email"}
        />
      ) : (
        <div className="preview-scroll preview-text">
          <TextBlocks text={email.text} />
        </div>
      )}
    </div>
  );
}
