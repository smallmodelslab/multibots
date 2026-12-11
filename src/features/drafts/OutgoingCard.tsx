import { ChevronDownIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { bytes, cn } from "@/lib/utils";
import { uploadLimits, type Bot } from "@wrkrsh/multibots-runtime";
import type {
  DraftCard,
  DraftEdit,
  DraftFile,
  DraftsCommands,
} from "../../shared/features/drafts";
import { CardAction, CardFrame } from "../bots/CardFrame";
import { bridge, featureClient, messageOf } from "../data";
import type { CardProps } from "../feature";
import { upload } from "../files";
import { Hint } from "../shell/Hint";
import { CloseIcon, PaperclipIcon } from "../shell/icons";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu";
import "./drafts.css";

const drafts = featureClient<DraftsCommands>("drafts");

// What the user wrote over a draft and has yet to send, as they typed it, for
// the card as it was then (`at`): kept for the window's session, so leaving
// the conversation or reloading into an update keeps it, but for the files
// they added, which a reload drops.
type Typed = {
  at: number;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  files: string[];
};
const keyOf = (cardId: string) => `multibots.outgoing.${cardId}`;
const addedFiles = new Map<string, File[]>();

// Addresses with commas between; a name in quotes keeps its own, and those
// the user left as they were are as they came.
const listOf = (text: string, came: string[] = []) =>
  text === came.join(", ")
    ? came
    : (text.match(/(?:"[^"]*"|[^,;])+/g) ?? [])
        .map((each) => each.trim())
        .filter(Boolean);

const typedOf = (data: DraftCard, at: number): Typed => ({
  at,
  bcc: (data.bcc ?? []).join(", "),
  body: data.body,
  cc: (data.cc ?? []).join(", "),
  files: data.files.map(({ path }) => path),
  subject: data.subject ?? "",
  to: data.to.join(", "),
});

const open = (bot: Bot, path: string) =>
  bridge
    .openFile(bot.id, path)
    .catch((error: unknown) => toastError(messageOf(error)));

const marks = { changed: "Changed", gone: "Deleted" };

// A file that goes with it, which opens on a click, and what became of it
// since the draft was made.
const FileRow = ({
  busy,
  changed,
  name,
  onOpen,
  onRemove,
  size,
}: Pick<DraftFile, "changed" | "name" | "size"> & {
  busy?: boolean;
  onOpen?: () => void;
  onRemove?: () => void;
}) => (
  <div className="outgoing-file">
    <button
      className="context-card sent-file glow"
      disabled={!onOpen || changed === "gone"}
      onClick={onOpen}
      type="button"
    >
      <span aria-hidden="true" className="context-icon">
        <PaperclipIcon />
      </span>
      <span className="sent-file-name">{name}</span>
      <span className={cn("sent-file-size", changed && "is-changed")}>
        {changed ? marks[changed] : bytes(size)}
      </span>
    </button>
    {onRemove ? (
      <Hint label="Remove">
        <button
          aria-label={`Remove ${name}`}
          className="icon-button"
          disabled={busy}
          onClick={onRemove}
          type="button"
        >
          <CloseIcon />
        </button>
      </Hint>
    ) : null}
  </div>
);

const Row = ({
  beside,
  children,
  name,
}: {
  beside?: ReactNode;
  children: ReactNode;
  name: string;
}) => (
  <div className="outgoing-row">
    <span className="outgoing-name">{name}</span>
    <span className="outgoing-value">{children}</span>
    {beside}
  </div>
);

// Whether the bot's messages wait for the user, and the choice to have it
// send what they ask for at once.
const Approval = ({ bot, hold }: { bot: Bot; hold: string | null }) => {
  const off = drafts.use("off", null, bot.id);
  const set = async (next: boolean) => {
    try {
      await drafts.call("setOff", { off: next }, bot.id);
    } catch (error) {
      toastError(`Couldn't save. ${messageOf(error)}`);
    }
  };
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button className="outgoing-approval" size="xs" variant="ghost" />
        }
      >
        {off ? "Drafts are off" : "Needs approval"}
        <ChevronDownIcon aria-hidden size={12} />
      </MenuTrigger>
      <MenuContent align="end">
        <Hint label={hold}>
          <MenuItem disabled={hold !== null} onClick={() => void set(!off)}>
            {off
              ? `Turn drafts on for ${bot.name}`
              : `Disable drafts for ${bot.name}`}
          </MenuItem>
        </Hint>
      </MenuContent>
    </Menu>
  );
};

const outcomes = {
  discarded: "Discarded",
  replaced: "Written again",
  sent: "Sent",
};

// A draft the user sent or discarded, as it went.
const Decided = ({ bot, card, hold }: CardProps<DraftCard>) => {
  const { app, bcc, body, cc, files, more, outcome, subject, to } = card.data;
  const off = drafts.use("off", null, bot.id);
  const when = new Date(card.at).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <CardFrame
      head={
        <div className="outgoing-head">
          <span>
            {`${app} · ${outcomes[outcome ?? "sent"]}${outcome === "sent" ? ` ${when}` : ""}`}
          </span>
          {off ? <Approval bot={bot} hold={hold} /> : null}
        </div>
      }
      muted={outcome !== "sent"}
    >
      <div className="outgoing">
        {to.length ? <Row name="To">{to.join(", ")}</Row> : null}
        {cc?.length ? <Row name="Cc">{cc.join(", ")}</Row> : null}
        {bcc?.length ? <Row name="Bcc">{bcc.join(", ")}</Row> : null}
        {subject ? <Row name="Subject">{subject}</Row> : null}
        {more?.map(([name, value]) => (
          <Row key={name} name={name}>
            {value}
          </Row>
        ))}
        {body ? <div className="outgoing-body">{body}</div> : null}
        {files.map((file) => (
          <FileRow
            {...file}
            changed={undefined}
            key={file.path}
            onOpen={() => void open(bot, file.path)}
          />
        ))}
      </div>
    </CardFrame>
  );
};

// A message the bot wrote for someone, for the user to change and send, or
// discard.
const Waiting = ({
  bot,
  card,
  decide,
  deciding,
  hold,
}: CardProps<DraftCard>) => {
  const { data } = card;
  const { fixed = [], more } = data;
  const [typed, setTyped] = useState<Typed>(() => {
    const kept = JSON.parse(
      sessionStorage.getItem(keyOf(card.id)) ?? "null",
    ) as Typed | null;
    return kept?.at === card.at ? kept : typedOf(data, card.at);
  });
  const [added, setAdded] = useState(() => addedFiles.get(card.id) ?? []);
  const [copies, setCopies] = useState(
    () => Boolean(typed.cc) || Boolean(typed.bcc),
  );
  const [sending, setSending] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const add = (files: File[]) => {
    addedFiles.set(card.id, files);
    setAdded(files);
  };
  // A try that failed, or stopped at a file that changed, brings the card
  // back with what the user wrote in it.
  if (typed.at !== card.at) {
    sessionStorage.removeItem(keyOf(card.id));
    setTyped(typedOf(data, card.at));
    add([]);
  }
  const type = (change: Partial<Typed>) => {
    const next = { ...typed, ...change };
    sessionStorage.setItem(keyOf(card.id), JSON.stringify(next));
    setTyped(next);
  };
  const can = (part: NonNullable<DraftCard["fixed"]>[number]) =>
    !fixed.includes(part);
  const files = data.files.filter(({ path }) => typed.files.includes(path));
  const changed = files.filter((file) => file.changed === "changed");
  const gone = files.find((file) => file.changed === "gone");
  const answer = async (choice: "discard" | "send") => {
    setSending(choice === "send");
    try {
      const edit: DraftEdit = {
        added: choice === "send" ? await Promise.all(added.map(upload)) : [],
        bcc: listOf(typed.bcc, data.bcc),
        body: typed.body,
        cc: listOf(typed.cc, data.cc),
        files: typed.files,
        subject: typed.subject,
        to: listOf(typed.to, data.to),
      };
      decide(choice, edit);
    } catch (error) {
      toastError(messageOf(error));
    }
  };
  const pick = (picked: File[]) => {
    const large = picked.find(({ size }) => size > uploadLimits.bytes);
    if (large)
      toastError(`${large.name} is larger than ${bytes(uploadLimits.bytes)}.`);
    else if (files.length + added.length + picked.length > uploadLimits.count)
      toastError(`A message carries at most ${uploadLimits.count} files.`);
    else add([...added, ...picked]);
  };
  const field = (
    part: "bcc" | "cc" | "subject" | "to",
    name: string,
    beside?: ReactNode,
  ) =>
    can(part) ? (
      <label className="outgoing-row">
        <span className="outgoing-name">{name}</span>
        <input
          disabled={deciding}
          onChange={({ target }) => type({ [part]: target.value })}
          spellCheck={part === "subject"}
          value={typed[part]}
        />
        {beside}
      </label>
    ) : typed[part] ? (
      <Row beside={beside} name={name}>
        {typed[part]}
      </Row>
    ) : null;
  const missing =
    can("to") && !listOf(typed.to).length
      ? "Say who it goes to first."
      : gone
        ? `${gone.name} was deleted. Remove it to send the message.`
        : !typed.body.trim() &&
            !files.length &&
            !added.length &&
            !typed.subject &&
            can("body")
          ? "Write the message first."
          : null;
  return (
    <CardFrame
      actions={
        <>
          {can("files") ? (
            <>
              <Button
                className="outgoing-attach"
                disabled={deciding}
                onClick={() => picker.current?.click()}
                size="sm"
                variant="ghost"
              >
                <PaperclipIcon />
                Attach
              </Button>
              <input
                hidden
                multiple
                onChange={({ target }) => {
                  pick([...(target.files ?? [])]);
                  target.value = "";
                }}
                ref={picker}
                type="file"
              />
            </>
          ) : null}
          <CardAction
            deciding={deciding}
            hold={hold}
            onClick={() => void answer("discard")}
            quiet
          >
            Discard
          </CardAction>
          <CardAction
            deciding={deciding}
            hold={hold ?? missing}
            onClick={() => void answer("send")}
          >
            {deciding && sending ? "Sending…" : "Send"}
          </CardAction>
        </>
      }
      error={
        data.error ??
        (changed.length
          ? `${changed.map(({ name }) => name).join(", ")} changed after this was written. Look at it, then send.`
          : null)
      }
      head={
        <div className="outgoing-head">
          <span>{data.app}</span>
          <Approval bot={bot} hold={hold} />
        </div>
      }
    >
      <div className="outgoing is-waiting">
        {field(
          "to",
          "To",
          (can("cc") || can("bcc")) && !copies ? (
            <button
              className="outgoing-copies glow"
              disabled={deciding}
              onClick={() => setCopies(true)}
              type="button"
            >
              Cc Bcc
            </button>
          ) : null,
        )}
        {copies ? field("cc", "Cc") : null}
        {copies ? field("bcc", "Bcc") : null}
        {field("subject", "Subject")}
        {more?.map(([name, value]) => (
          <Row key={name} name={name}>
            {value}
          </Row>
        ))}
        {can("body") ? (
          <textarea
            aria-label="Message"
            disabled={deciding}
            onChange={({ target }) => type({ body: target.value })}
            placeholder="Write a message"
            rows={2}
            value={typed.body}
          />
        ) : typed.body ? (
          <div className="outgoing-body">{typed.body}</div>
        ) : null}
        {files.map((file) => (
          <FileRow
            {...file}
            busy={deciding}
            key={file.path}
            onOpen={() => void open(bot, file.path)}
            onRemove={() =>
              type({ files: typed.files.filter((path) => path !== file.path) })
            }
          />
        ))}
        {added.map((file, index) => (
          <FileRow
            busy={deciding}
            key={`${index}:${file.name}`}
            name={file.name}
            onRemove={() => add(added.filter((each) => each !== file))}
            size={file.size}
          />
        ))}
      </div>
    </CardFrame>
  );
};

// A message a bot wrote to someone through one of the user's apps.
const OutgoingCard = (props: CardProps<DraftCard>) =>
  props.card.state === "waiting" ? (
    <Waiting {...props} />
  ) : (
    <Decided {...props} />
  );
export default OutgoingCard;
