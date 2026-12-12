import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import { bytes } from "@/lib/utils";
import type {
  Bot,
  BotDetail,
  Host,
  VoiceSettings,
} from "@wrkrsh/multibots-runtime";
import { languages, speeds, voices } from "../../shared/voice";
import {
  bridge,
  botKey,
  call,
  messageOf,
  patch,
  refresh,
  useAppState,
  useBotDetail,
} from "../data";
import type { DetailsTab as Tab } from "../feature";
import { useFlag } from "../flags";
import { pointAt, revealed, useDetailsTab, useRevealAsked } from "../open";
import { Hint } from "../shell/Hint";
import { CloseIcon, FileIcon } from "../shell/icons";
import { DetailsSections, ScreenParts } from "../slots";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Tabs } from "../ui/tabs";
import { BotAvatar } from "./BotAvatar";
import { BotWhiteboard } from "./BotWhiteboard";
import { cue } from "./avatars";
import { LiveScreen } from "./LiveScreen";
import { Section } from "./Section";
import { AppearanceSection } from "../avatars/AppearanceSection";

const tabs = [
  ["computer", "Computer"],
  ["library", "Library"],
  ["details", "Details"],
] as const satisfies [Tab, string][];

const update = (
  bot: Bot,
  change: Partial<
    Pick<
      Bot,
      "name" | "instructions" | "voice" | "hue" | "accessories" | "runsOn"
    >
  >,
) => {
  patch<BotDetail | null>(botKey(bot.id), (current) =>
    current ? { ...current, bot: { ...current.bot, ...change } } : current,
  );
  // One that fails is taken back.
  call({ botId: bot.id, type: "bot.update", ...change }).catch(
    (error: unknown) => {
      void refresh(botKey(bot.id));
      toastError(messageOf(error));
    },
  );
};

// A field that keeps what it says until it loses focus, then saves it.
export const useField = (saved: string, save: (value: string) => void) => {
  const [draft, setDraft] = useState<string | null>(null);
  return {
    onBlur: () => {
      if (draft !== null && draft !== saved) save(draft);
      setDraft(null);
    },
    onChange: (event: { currentTarget: { value: string } }) =>
      setDraft(event.currentTarget.value),
    value: draft ?? saved,
  };
};

// One of the bot's settings, and what it can be.
const Choice = ({
  label,
  onChange,
  options,
  value,
}: {
  label: string;
  onChange: (value: string) => void;
  options: [value: string, name: string, disabled?: boolean][];
  value: string;
}) => (
  <div className="flex items-center justify-between gap-3">
    {label}
    <Select
      onValueChange={(next) => next !== null && onChange(next)}
      value={value}
    >
      <SelectTrigger aria-label={label} size="sm">
        <SelectValue>
          {(current: string) => options.find(([each]) => each === current)?.[1]}
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        {options.map(([each, name, disabled]) => (
          <SelectItem disabled={disabled} key={each} value={each}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  </div>
);

// Its voice is one of ChatGPT's, or of the speech server's when its
// computer speaks on the user's own model, where it may also keep the
// server's default.
const VoiceSettingsSection = ({
  bot,
  host,
  voice,
}: {
  bot: Bot;
  host: Host;
  voice: VoiceSettings;
}) => {
  const set = (change: Partial<VoiceSettings>) =>
    update(bot, { voice: { ...voice, ...change } });
  const own = host.voice?.kind === "own" ? host.voice.voices : null;
  return (
    <Section title="Voice chat">
      {own ? (
        <Choice
          label="Voice"
          onChange={(value) =>
            set({ ownVoice: value === "default" ? null : value })
          }
          options={[
            ["default", "Default"],
            ...own.map((each): [string, string] => [each, each]),
          ]}
          value={
            voice.ownVoice && own.includes(voice.ownVoice)
              ? voice.ownVoice
              : "default"
          }
        />
      ) : (
        <Choice
          label="Voice"
          onChange={(value) => set({ voice: value })}
          options={voices.map((each) => [
            each,
            each[0]!.toUpperCase() + each.slice(1),
          ])}
          value={voice.voice}
        />
      )}
      <Choice
        label="Speed"
        onChange={(value) => set({ speed: value as VoiceSettings["speed"] })}
        options={Object.entries(speeds)}
        value={voice.speed}
      />
      <Choice
        label="Language"
        onChange={(value) => set({ language: value === "auto" ? null : value })}
        options={[
          ["auto", "Auto-detect"],
          ...languages.map((each): [string, string] => [each, each]),
        ]}
        value={voice.language ?? "auto"}
      />
    </Section>
  );
};

// Where the bot runs: any of the user's servers, or the one they pick, where
// it waits while that is offline.
const RunsOnSection = ({ bot }: { bot: Bot }) => {
  const state = useAppState();
  const flag = useFlag("cloud");
  if (!state || !(flag || state.cloud !== "off" || bot.runsOn)) return null;
  const servers = state.hosts.filter(({ server }) => server);
  const picked = bot.runsOn;
  const away = picked && !servers.some(({ id }) => id === picked.id);
  return (
    <Section title="Server">
      <Choice
        label="Runs on"
        onChange={(value) => {
          const server = servers.find(({ id }) => id === value);
          if (value === picked?.id) return;
          update(bot, {
            runsOn: server ? { id: server.id, name: server.name } : null,
          });
        }}
        options={[
          ["any", "Automatic"],
          ...servers.map(({ id, name, self }): [string, string] => [
            id,
            self ? `${name} (this computer)` : name,
          ]),
          ...(away
            ? [[picked.id, `${picked.name} (offline)`] as [string, string]]
            : []),
          // Not there to pick, though the user has it.
          ...(state.cloud === "offline" && !picked
            ? [
                ["cloud", "Multibots Cloud (offline)", true] as [
                  string,
                  string,
                  boolean,
                ],
              ]
            : []),
        ]}
        value={picked?.id ?? "any"}
      />
    </Section>
  );
};

const DetailsTab = ({
  bot,
  detail,
  host,
}: {
  bot: Bot;
  detail: BotDetail;
  host: Host;
}) => {
  const instructions = useField(detail.bot.instructions, (value) =>
    update(bot, { instructions: value }),
  );
  return (
    <>
      <AppearanceSection
        bot={detail.bot}
        onChange={(change) => update(bot, change)}
      />
      <Section title="Instructions">
        <textarea
          {...instructions}
          aria-label="Instructions"
          className="details-instructions"
          placeholder="What's it for?"
          rows={4}
        />
      </Section>
      <RunsOnSection bot={detail.bot} />
      <VoiceSettingsSection bot={bot} host={host} voice={detail.bot.voice} />
    </>
  );
};

// The files in a team bot's folder, each opened as the user's computer opens
// it; the user's own bots have the library feature's.
export const LibraryTab = ({ bot, detail }: { bot: Bot; detail: BotDetail }) =>
  detail.files.length ? (
    <div className="-mx-2 flex flex-col">
      {detail.files.map((file) => (
        <button
          className="details-row glow"
          data-reveal={`file:${file.path}`}
          key={file.path}
          onClick={() =>
            bridge
              .openFile(bot.id, file.path)
              .catch((error: unknown) => toastError(messageOf(error)))
          }
          type="button"
        >
          <FileIcon />
          <span className="min-w-0 flex-1 truncate">{file.path}</span>
          <span className="shrink-0 text-muted-foreground">
            {bytes(file.size)}
          </span>
        </button>
      ))}
    </div>
  ) : (
    <p className="library-empty m-0 text-muted-foreground">No files yet</p>
  );

// What it last ran in its shell, newest first.
export const Commands = ({ detail }: { detail: BotDetail }) =>
  detail.commands.length ? (
    <Section title="Commands">
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {detail.commands.toReversed().map((command, index) => (
          <li
            className="truncate font-mono text-xs select-text"
            key={index}
            title={command}
          >
            {command}
          </li>
        ))}
      </ul>
    </Section>
  ) : null;

const ComputerTab = ({
  bot,
  detail,
  host,
}: {
  bot: Bot;
  detail: BotDetail;
  host: Host;
}) => {
  // A server opens its own copy of the bot's folder.
  const server = useAppState()?.hosts[0]?.server;
  return (
    <>
      <Section title="Whiteboard">
        <BotWhiteboard bot={bot} />
      </Section>
      <Section title="Runs on">
        <div className="flex flex-col">
          <span className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-[var(--green)]"
            />
            {host.self ? `${host.name} (this computer)` : host.name}
          </span>
          <span className="pl-3.5 text-muted-foreground">
            {host.os},{" "}
            {host.model ? `on ${host.model}` : "not signed in to ChatGPT"}
          </span>
        </div>
      </Section>
      <ScreenSection bot={bot} detail={detail} host={host} />
      {server ? (
        <Section title="Folder">
          <Button
            className="self-start"
            onClick={() =>
              void bridge
                .openFolder(bot.id)
                .catch((error: unknown) => toastError(messageOf(error)))
            }
            size="sm"
            variant="ghost"
          >
            Open
          </Button>
        </Section>
      ) : null}
      <Commands detail={detail} />
    </>
  );
};

// The screen the bot sees and uses: live from another computer; on this one,
// the user's own, so only what it takes to let bots use it.
const ScreenSection = ({
  bot,
  detail,
  host,
}: {
  bot: Bot;
  detail: BotDetail;
  host: Host;
}) =>
  host.screen === "ready" && !host.self ? (
    <Section title="Screen">
      <div className="grid gap-2">
        <div className="[grid-area:1/1]">
          <LiveScreen hostId={host.id} />
        </div>
        <ScreenParts bot={bot} detail={detail} host={host} />
      </div>
    </Section>
  ) : host.screen === "blocked" ? (
    <Section title="Screen">
      <p className="m-0 text-muted-foreground">
        {host.self
          ? bridge.platform === "linux"
            ? "Bots here can use this screen once you share it."
            : "Bots here can use this screen once Multidesktop Bridge is allowed to record and control it."
          : `Bots on ${host.name} can use its screen once it is allowed there.`}
      </p>
      {host.self ? (
        <Button
          className="self-start"
          onClick={() => void bridge.allowScreen()}
          size="sm"
          variant="secondary"
        >
          Allow
        </Button>
      ) : null}
    </Section>
  ) : null;

// A bot's own panel beside its conversation, as Grok Bot shows one: the bot,
// then one of its tabs at a time.
export const DetailsPanel = <T extends string>({
  bot,
  children,
  note,
  onClose,
  onName,
  onTab,
  tab,
  tabs,
}: {
  bot: Bot;
  children: ReactNode;
  // A line under its name.
  note: string;
  onClose: () => void;
  // Renames it; null for one the user can't rename.
  onName: ((name: string) => void) | null;
  onTab: (tab: T) => void;
  tab: T;
  tabs: readonly (readonly [T, string])[];
}) => {
  // Something of it opened from elsewhere, such as a file that was searched
  // for, once its tab shows it.
  const content = useRef<HTMLDivElement>(null);
  const asked = useRevealAsked();
  useEffect(() => {
    if (!asked) return;
    const look = () => {
      const element = content.current!.querySelector(
        `[data-reveal="${CSS.escape(asked)}"]`,
      );
      if (!element) return;
      pointAt(element);
      revealed();
    };
    look();
    // The bot's files and a feature's section may still be on their way.
    const observer = new MutationObserver(look);
    observer.observe(content.current!, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [asked]);
  const name = useField(
    bot.name,
    (value) => value.trim() && onName?.(value.trim()),
  );
  return (
    <aside
      className="details"
      style={{ "--bot-hue": bot.hue } as CSSProperties}
    >
      <div className="details-top">
        <Hint label="Close" side="bottom">
          <button
            aria-label="Close"
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <CloseIcon />
          </button>
        </Hint>
      </div>
      <div className="details-scroll" ref={content}>
        <header className="flex flex-col items-center gap-3 text-center">
          <Hint label={`Poke ${bot.name}`}>
            <button
              aria-label={`Poke ${bot.name}`}
              className="glow rounded-full border-0 bg-transparent p-0 transition-transform active:scale-95"
              onClick={() => cue(bot.id, "poked")}
              type="button"
            >
              <BotAvatar bot={bot} size={72} />
            </button>
          </Hint>
          <div className="flex w-full flex-col items-center gap-0.5">
            {onName ? (
              <input
                {...name}
                aria-label="Name"
                className="details-name"
                maxLength={40}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                spellCheck={false}
              />
            ) : (
              <h2 className="details-name m-0">{bot.name}</h2>
            )}
            <span className="text-muted-foreground">{bot.working ?? note}</span>
          </div>
        </header>
        {tabs.length ? (
          <Tabs
            className="justify-center"
            onChange={onTab}
            tabs={tabs}
            value={tab}
          />
        ) : null}
        {children}
      </div>
    </aside>
  );
};

// A bot of the user's own: its whiteboard and the computer it runs on, its
// library of files, and its details.
export const Details = ({
  bot,
  host,
  onClose,
}: {
  bot: Bot;
  host: Host;
  onClose: () => void;
}) => {
  const detail = useBotDetail(bot.id);
  const [tab, setTab] = useDetailsTab();
  return (
    <DetailsPanel
      bot={bot}
      note={host.self ? "On this computer" : `On ${host.name}`}
      onClose={onClose}
      onName={(name) => update(bot, { name })}
      onTab={setTab}
      tab={tab}
      tabs={tabs}
    >
      {detail ? (
        <>
          <DetailsSections
            bot={bot}
            detail={detail}
            first
            host={host}
            tab={tab}
          />
          {tab === "details" ? (
            <DetailsTab bot={bot} detail={detail} host={host} key={bot.id} />
          ) : tab === "computer" ? (
            <ComputerTab bot={bot} detail={detail} host={host} />
          ) : null}
          <DetailsSections bot={bot} detail={detail} host={host} tab={tab} />
        </>
      ) : null}
    </DetailsPanel>
  );
};
