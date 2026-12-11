import { ContactRound, Globe, KeyRound, Plus } from "lucide-react";
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { can, featuresHold } from "@wrkrsh/multibots-runtime";
import type { AppState } from "../../shared/bridge";
import {
  contactFields,
  contactName,
  fullName,
  loginName,
  siteName,
  type Contact,
  type ContactField,
  type Login,
  type Secret,
  type VaultCommands,
} from "../../shared/features/vault";
import { featureClient, messageOf } from "../data";
import { SettingField } from "../settings/SettingField";
import { SettingsSection } from "../settings/SettingsSection";
import { Hint } from "../shell/Hint";
import { Button } from "../ui/button";
import { confirm } from "../ui/confirm";
import { Input } from "../ui/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { largestCsv, loginsOf, type ImportedLogin } from "./csv";
import { SecretInput } from "./SecretInput";
import "./vault.css";

const client = featureClient<VaultCommands>("vault");

// Past this many, the list has a field to find one in.
const many = 8;

type Entry =
  | { kind: "login"; item: Login }
  | { kind: "contact"; item: Contact }
  | { kind: "secret"; item: Secret };
type Kind = Entry["kind"];

const icons = { contact: ContactRound, login: Globe, secret: KeyRound };

const wordsOf = (entry: Entry): [name: string, about: string] => {
  const about = (...parts: string[]) => parts.filter(Boolean).join(" · ");
  if (entry.kind === "login") {
    const { hint, username, website } = entry.item;
    return [siteName(website), about(username, hint)];
  }
  if (entry.kind === "secret") return [entry.item.name, entry.item.description];
  const { address_line_1, city, email, hint } = entry.item;
  const name = contactName(entry.item);
  const full = fullName(entry.item);
  return [
    name,
    about(
      full === name ? "" : full,
      [address_line_1, city].filter(Boolean).join(", ") || email,
      hint,
    ),
  ];
};

// The form of one thing in the vault, or a new one, in place of its row.
const ItemForm = ({
  children,
  name,
  id,
  onClose,
  save,
}: {
  children: ReactNode;
  // What it is called, and its id, once it is in the vault.
  name?: string;
  id?: string;
  onClose: () => void;
  save: () => Promise<unknown>;
}) => {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      onClose();
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };
  const remove = async () => {
    if (
      id &&
      (await confirm({
        action: "Remove",
        detail: "Your bots can't use it after that.",
        title: `Remove ${name} from your vault?`,
      }))
    )
      await act(() => client.call("remove", { id }));
  };
  return (
    <form
      className="vault-form"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (!busy) void act(save);
      }}
    >
      {children}
      {problem ? (
        <p className="m-0 pb-2 text-destructive" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex gap-1.5 pt-1.5">
        {id ? (
          <Button
            className="border border-input"
            disabled={busy}
            onClick={() => void remove()}
            size="sm"
            type="button"
            variant="destructive"
          >
            Remove
          </Button>
        ) : null}
        <Button
          className="ml-auto border border-input"
          onClick={onClose}
          size="sm"
          type="button"
          variant="ghost"
        >
          Cancel
        </Button>
        <Button disabled={busy} size="sm" type="submit">
          <Spinner spinning={busy} />
          Save
        </Button>
      </div>
    </form>
  );
};

const TextField = ({
  first,
  label,
  onChange,
  placeholder,
  type = "text",
  value,
}: {
  // It has the focus as the form opens.
  first?: boolean;
  label: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: "text" | "password";
  value: string;
}) => {
  const id = useId();
  return (
    <SettingField id={id} label={label}>
      <Input
        autoComplete="off"
        autoFocus={first}
        id={id}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={placeholder}
        spellCheck={false}
        type={type}
        value={value}
      />
    </SettingField>
  );
};

type FormProps<T> = { item?: T; onClose: () => void };

const hintField = {
  label: "Hint",
  placeholder: "When bots should use it, such as for work purchases",
};

const LoginForm = ({ item, onClose }: FormProps<Login>) => {
  const [login, setLogin] = useState({
    hint: item?.hint ?? "",
    password: "",
    username: item?.username ?? "",
    website: item ? siteName(item.website) : "",
  });
  const set = (field: keyof typeof login) => (value: string) =>
    setLogin((now) => ({ ...now, [field]: value }));
  return (
    <ItemForm
      id={item?.id}
      name={item && loginName(item)}
      onClose={onClose}
      save={() =>
        client.call("saveLogin", {
          ...login,
          id: item?.id,
          // Left as it was shown, it is the website it was.
          website:
            item && login.website === siteName(item.website)
              ? item.website
              : login.website,
        })
      }
    >
      <TextField
        first
        label="Website"
        onChange={set("website")}
        placeholder="github.com"
        value={login.website}
      />
      <TextField
        label="Username or email"
        onChange={set("username")}
        value={login.username}
      />
      <TextField
        label="Password"
        onChange={set("password")}
        placeholder={item ? "Saved. Type a new one to change it" : undefined}
        type="password"
        value={login.password}
      />
      <TextField {...hintField} onChange={set("hint")} value={login.hint} />
    </ItemForm>
  );
};

const ContactForm = ({ item, onClose }: FormProps<Contact>) => {
  const [contact, setContact] = useState(
    () =>
      Object.fromEntries(
        ["nickname", "hint", ...Object.keys(contactFields)].map((field) => [
          field,
          item?.[field as ContactField] ?? "",
        ]),
      ) as Omit<Contact, "id">,
  );
  const set = (field: keyof typeof contact) => (value: string) =>
    setContact((now) => ({ ...now, [field]: value }));
  return (
    <ItemForm
      id={item?.id}
      name={item && contactName(item)}
      onClose={onClose}
      save={() => client.call("saveContact", { ...contact, id: item?.id })}
    >
      <TextField
        first
        label="Call it"
        onChange={set("nickname")}
        placeholder="Home"
        value={contact.nickname}
      />
      {(Object.keys(contactFields) as ContactField[]).map((field) => (
        <TextField
          key={field}
          label={contactFields[field]}
          onChange={set(field)}
          value={contact[field]}
        />
      ))}
      <TextField {...hintField} onChange={set("hint")} value={contact.hint} />
    </ItemForm>
  );
};

const SecretForm = ({ item, onClose }: FormProps<Secret>) => {
  const valueId = useId();
  const [secret, setSecret] = useState({
    description: item?.description ?? "",
    name: item?.name ?? "",
    value: "",
  });
  const set = (field: keyof typeof secret) => (value: string) =>
    setSecret((now) => ({ ...now, [field]: value }));
  return (
    <ItemForm
      id={item?.id}
      name={item?.name}
      onClose={onClose}
      save={() => client.call("saveSecret", { ...secret, id: item?.id })}
    >
      <TextField
        first
        label="Name"
        onChange={(name) =>
          set("name")(name.toUpperCase().replace(/[ -]/g, "_"))
        }
        placeholder="GITHUB_TOKEN"
        value={secret.name}
      />
      <TextField
        label="What it is"
        onChange={set("description")}
        placeholder="Your bots see this, never the secret"
        value={secret.description}
      />
      <SettingField id={valueId} label="Secret">
        <SecretInput
          id={valueId}
          onChange={(event) => set("value")(event.currentTarget.value)}
          placeholder={item ? "Saved. Type a new one to replace it" : undefined}
          value={secret.value}
        />
      </SettingField>
    </ItemForm>
  );
};

const EntryForm = ({ entry, onClose }: { entry: Entry; onClose: () => void }) =>
  entry.kind === "login" ? (
    <LoginForm item={entry.item} onClose={onClose} />
  ) : entry.kind === "contact" ? (
    <ContactForm item={entry.item} onClose={onClose} />
  ) : (
    <SecretForm item={entry.item} onClose={onClose} />
  );

const countOf = (count: number) =>
  count === 1 ? "1 login" : `${count} logins`;

// The logins of another password manager, from its CSV file: which are ready,
// which are here already and which can't come, before any is taken.
const ImportForm = ({
  logins: here,
  onClose,
}: {
  logins: Login[];
  onClose: () => void;
}) => {
  const picker = useRef<HTMLInputElement>(null);
  const [found, setFound] = useState<ImportedLogin[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  const have = new Set(here.map(loginName));
  const rows = (found ?? []).map((login) => {
    const name = loginName(login);
    const known = !login.problem && have.has(name);
    if (!login.problem) have.add(name);
    return {
      ...login,
      note: login.problem ?? (known ? "Already saved" : null),
    };
  });
  const ready = rows.filter(({ note }) => note === null);
  const choose = async (file: File | undefined) => {
    if (!file) return;
    setProblem(null);
    try {
      if (file.size > largestCsv)
        throw new Error("Choose a CSV file under 5 MB.");
      setFound(loginsOf(await file.text()));
    } catch (error) {
      setFound(null);
      setProblem(messageOf(error));
    }
  };
  const take = async () => {
    setBusy(true);
    setProblem(null);
    try {
      setAdded(
        await client.call(
          "importLogins",
          ready.map(({ password, username, website }) => ({
            password,
            username,
            website,
          })),
        ),
      );
    } catch (error) {
      setProblem(messageOf(error));
    }
    setBusy(false);
  };
  if (added !== null)
    return (
      <div className="vault-form">
        <p className="m-0 py-2">
          Imported {countOf(added)}. Delete the CSV file now: anyone who opens
          it can read every password in it.
        </p>
        <div className="flex justify-end">
          <Button onClick={onClose} size="sm">
            Done
          </Button>
        </div>
      </div>
    );
  return (
    <div className="vault-form">
      <input
        accept=".csv,text/csv"
        hidden
        onChange={(event) => {
          void choose(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }}
        ref={picker}
        type="file"
      />
      {found ? (
        <ul className="vault-import">
          {rows.map(({ note, username, website }, at) => (
            <li className={note ? "is-left" : undefined} key={at}>
              <span className="vault-words">
                {siteName(website) || "No website"}
                {username ? <span> · {username}</span> : null}
              </span>
              {note ? <span>{note}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 py-2">
          Export your passwords as a CSV file from 1Password, Apple Passwords,
          Bitwarden, Chrome, Edge, Firefox or LastPass, and choose it here.
        </p>
      )}
      {problem ? (
        <p className="m-0 pb-2 text-destructive" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="flex justify-end gap-1.5 pt-1.5">
        <Button
          className="border border-input"
          onClick={onClose}
          size="sm"
          variant="ghost"
        >
          Cancel
        </Button>
        {found ? (
          <Hint
            label={
              ready.length ? null : "Nothing in this file is new to your vault."
            }
          >
            <Button
              disabled={busy || !ready.length}
              focusableWhenDisabled
              onClick={() => void take()}
              size="sm"
            >
              <Spinner spinning={busy} />
              Import {countOf(ready.length)}
            </Button>
          </Hint>
        ) : (
          <Button onClick={() => picker.current?.click()} size="sm">
            Choose CSV file
          </Button>
        )}
      </div>
    </div>
  );
};

const VaultSettings = ({ state }: { state: AppState }) => {
  const kept = client.use("list", null);
  const failure = client.useFailure("list", null);
  // What is open in place of a row: an item's id, or a new one.
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const close = () => setOpen(null);
  const servers = state.hosts.filter(({ online, server }) => online && server);
  const hold =
    featuresHold(state.hosts) ??
    (!servers.length
      ? "None of your servers is online."
      : servers.some((host) => can(host, "vault"))
        ? kept
          ? null
          : (failure ?? "Reading your vault…")
        : `Update Multibots on ${servers[0]!.name} first.`);
  const entries: Entry[] = [
    ...(kept?.logins ?? [])
      .toSorted((a, b) => loginName(a).localeCompare(loginName(b)))
      .map((item) => ({ item, kind: "login" }) as const),
    ...(kept?.contacts ?? []).map(
      (item) => ({ item, kind: "contact" }) as const,
    ),
    ...(kept?.secrets ?? [])
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((item) => ({ item, kind: "secret" }) as const),
  ];
  const wanted = search.trim().toLowerCase();
  const shown = entries.filter((entry) =>
    wordsOf(entry).some((words) => words.toLowerCase().includes(wanted)),
  );
  const adding: [kind: Kind | "import", label: string][] = [
    ["login", "Login"],
    ["contact", "Contact info"],
    ["secret", "Secret"],
    ["import", "Import from CSV…"],
  ];
  return (
    <SettingsSection
      action={
        <Menu>
          <Hint label={hold ?? "New item"}>
            <MenuTrigger
              disabled={hold !== null}
              render={
                <button
                  aria-disabled={hold !== null}
                  aria-label="New item"
                  className="icon-button"
                  type="button"
                />
              }
            >
              <Plus aria-hidden size={16} strokeWidth={1.5} />
            </MenuTrigger>
          </Hint>
          <MenuContent align="end">
            {adding.map(([kind, label]) => (
              <MenuItem key={kind} onClick={() => setOpen(kind)}>
                {label}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      }
      note="Every bot can fill these in and use them, and none sees a password or a secret. Each of your servers keeps them, sealed."
      title="Vault"
    >
      {open === "login" ? <LoginForm onClose={close} /> : null}
      {open === "contact" ? <ContactForm onClose={close} /> : null}
      {open === "secret" ? <SecretForm onClose={close} /> : null}
      {open === "import" ? (
        <ImportForm logins={kept?.logins ?? []} onClose={close} />
      ) : null}
      {entries.length > many ? (
        <div className="py-2">
          <Input
            aria-label="Find in your vault"
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder="Find"
            value={search}
          />
        </div>
      ) : null}
      {shown.length ? (
        <ul className="vault-list">
          {shown.map((entry) => {
            const { id } = entry.item;
            const [name, about] = wordsOf(entry);
            const Icon = icons[entry.kind];
            return (
              <li key={id}>
                {open === id ? (
                  <EntryForm entry={entry} onClose={close} />
                ) : (
                  <button
                    aria-label={`Change ${name}`}
                    className="vault-row"
                    onClick={() => setOpen(id)}
                    type="button"
                  >
                    <Icon aria-hidden size={16} strokeWidth={1.5} />
                    <span className="vault-words">
                      {name}
                      {about ? <span>{about}</span> : null}
                    </span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : open && !kept?.logins.some(({ id }) => id === open) ? null : (
        <p className="m-0 py-2.5 text-muted-foreground">
          {hold ?? (wanted ? "Nothing in your vault matches." : "Nothing yet.")}
        </p>
      )}
    </SettingsSection>
  );
};
export default VaultSettings;
