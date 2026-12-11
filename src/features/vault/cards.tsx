import { Lock } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import type { Host } from "@wrkrsh/multibots-runtime";
import {
  isSecret,
  unseen,
  type FormCard as Form,
  type SecretCard as Secret,
} from "../../shared/features/vault";
import { CardAction, CardFrame } from "../bots/CardFrame";
import { useAppState } from "../data";
import type { CardProps } from "../feature";
import { Hint } from "../shell/Hint";
import { Switch } from "../ui/switch";
import { SecretInput } from "./SecretInput";
import "./vault.css";

// What the user types into a card goes to their server with their answer, and
// is kept nowhere here: a card left half filled is empty when it is next
// shown.

// What a card is about, with a lock whose hint says what becomes of what is
// typed into it.
const Head = ({ children, kept }: { children: string; kept: string | null }) =>
  kept ? (
    <span className="vault-head">
      {children}
      <Hint label={kept}>
        <button aria-label={kept} type="button">
          <Lock aria-hidden size={12} strokeWidth={2} />
        </button>
      </Hint>
    </span>
  ) : (
    children
  );

// The fields of a card in one box, sent with Enter or its button.
const Fields = ({
  children,
  disabled,
  onSubmit,
}: {
  children: ReactNode;
  disabled: boolean;
  onSubmit: () => void;
}) => (
  <form
    className="vault-fields"
    onSubmit={(event: FormEvent) => {
      event.preventDefault();
      if (!disabled) onSubmit();
    }}
  >
    {children}
    <button hidden type="submit" />
  </form>
);

// Why the page or the app can't be filled now: the computer that has it must
// be online.
const pageHold = (server: Form["server"], hosts: Host[]) =>
  hosts.some(({ id, online }) => id === server.id && online)
    ? null
    : `${server.name} has it open, and isn't online.`;

export const FormCard = ({
  bot,
  card: { choice, data, state },
  decide,
  deciding,
  hold,
}: CardProps<Form>) => {
  const hosts = useAppState()?.hosts ?? [];
  const kept = unseen(data);
  const id = useId();
  const [values, setValues] = useState(() => data.fields.map(() => ""));
  const [save, setSave] = useState(false);
  if (state !== "waiting")
    return (
      <CardFrame
        error={choice === "fill" ? data.failure : null}
        head={data.where}
        muted={choice !== "fill" || Boolean(data.failure)}
      >
        {choice !== "fill"
          ? "Not filled in."
          : data.failure
            ? "Could not be filled in."
            : "Filled in."}
        {kept ? ` ${bot.name} isn't shown ${kept}.` : ""}
        {data.saved ? " Saved to your vault." : ""}
      </CardFrame>
    );
  const missing = data.item
    ? null
    : (data.fields.find((_, at) => !values[at]!.trim()) ?? null);
  const unable =
    hold ??
    pageHold(data.server, hosts) ??
    (missing ? `Enter the ${missing.label.toLowerCase()} first.` : null);
  const fill = () => decide("fill", data.item ? {} : { save, values });
  return (
    <CardFrame
      actions={
        <>
          <CardAction
            deciding={deciding}
            hold={hold}
            onClick={() => decide("dismiss")}
            quiet
          >
            Not now
          </CardAction>
          <CardAction deciding={deciding} hold={unable} onClick={fill}>
            Fill in
          </CardAction>
        </>
      }
      head={
        <Head
          kept={
            kept &&
            `Goes straight into ${data.where}. ${bot.name} isn't shown ${kept}.`
          }
        >
          {data.where}
        </Head>
      }
    >
      {data.item ? (
        `${data.item.name}, from your vault, goes in here. ${bot.name} can't tell which website an app shows, so check that it is the right one.`
      ) : (
        <>
          {data.why}
          <Fields disabled={deciding || unable !== null} onSubmit={fill}>
            {data.fields.map((field, at) => {
              const props = {
                disabled: deciding,
                id: `${id}-${at}`,
                value: values[at]!,
              };
              const change = (value: string) =>
                setValues((now) => now.with(at, value));
              return (
                <div className="vault-field" key={props.id}>
                  <label htmlFor={props.id}>{field.label}</label>
                  <input
                    {...props}
                    autoComplete="off"
                    onChange={(event) => change(event.currentTarget.value)}
                    spellCheck={false}
                    type={isSecret(field.kind) ? "password" : "text"}
                  />
                </div>
              );
            })}
            {data.saves ? (
              <div className="vault-field">
                <label htmlFor={`${id}-save`}>Save to your vault</label>
                <Switch
                  checked={save}
                  disabled={deciding}
                  id={`${id}-save`}
                  onCheckedChange={setSave}
                  size="sm"
                />
              </div>
            ) : null}
          </Fields>
        </>
      )}
    </CardFrame>
  );
};

export const SecretCard = ({
  bot,
  card: { choice, data, state },
  decide,
  deciding,
  hold,
}: CardProps<Secret>) => {
  const [value, setValue] = useState("");
  if (state !== "waiting")
    return (
      <CardFrame head={data.name} muted={choice !== "save"}>
        {choice === "save" ? "Saved securely and kept private." : "Not saved."}
      </CardFrame>
    );
  const unable = hold ?? (value.trim() ? null : "Enter it first.");
  const save = () => decide("save", { value });
  return (
    <CardFrame
      actions={
        <>
          <CardAction
            deciding={deciding}
            hold={hold}
            onClick={() => decide("dismiss")}
            quiet
          >
            Not now
          </CardAction>
          <CardAction deciding={deciding} hold={unable} onClick={save}>
            Save securely
          </CardAction>
        </>
      }
      head={
        <Head
          kept={`Kept in your vault for your bots' commands. ${bot.name} isn't shown it.`}
        >
          {data.name}
        </Head>
      }
    >
      {data.why}
      <Fields disabled={deciding || unable !== null} onSubmit={save}>
        <div className="vault-field">
          <SecretInput
            aria-label={data.description}
            disabled={deciding}
            onChange={(event) => setValue(event.currentTarget.value)}
            placeholder={data.description}
            value={value}
          />
        </div>
      </Fields>
    </CardFrame>
  );
};
