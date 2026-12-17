import type { SettingsProps } from "../feature";
import { useFlag } from "../flags";
import { SettingsSections } from "../slots";
import { AnalyticsSetting } from "./AnalyticsSetting";
import { ChannelSetting } from "./ChannelSetting";
import { bridge } from "../data";
import { AccountSetting } from "./AccountSetting";
import { ChromeSetting } from "./ChromeSetting";
import { CloudSetting } from "./CloudSetting";
import { FlagSettings } from "./FlagSettings";
import { ModelOrders } from "./ModelOrder";
import { ImessageSetting } from "./ImessageSetting";
import { MultidesktopSetting } from "./MultidesktopSetting";
import { MultiworkSetting } from "./MultiworkSetting";
import { OwnModelSettings } from "./OwnModelSetting";
import { PairingSetting } from "./PairingSetting";
import { ServerSetting } from "./ServerSetting";
import { SettingRow } from "./SettingRow";
import { SettingsSection } from "./SettingsSection";

const tailscaleNotes = {
  missing: "Install Tailscale to reach Multibots on your other computers.",
  stopped: "Turn on Tailscale to reach Multibots on your other computers.",
} as const;

// The user's computers running Multibots, found over Tailscale and reached
// with the pairing code they share, the servers among them; and, last,
// whether this computer is a server, and the user's Multibots Cloud; a server shows what its bots and
// voice chats run on: its ChatGPT and Grok sign-ins and the models the user
// hosts, any or all, and the order each capability tries them in; and the
// Multidesktop through which its bots use its screen and the user's other
// computers, the user's Messages, which its bots read, and its link to the
// user's Multiwork; then what the features set (../slots.tsx), the channel
// updates follow, the flags of features in progress, and whether this computer
// tells us how Multibots is used.
export const Settings = ({ onSelect, state }: SettingsProps) => {
  const self = state.hosts[0]!;
  const cloud = useFlag("cloud") || state.cloud !== "off";
  return (
    <div className="pane settings-pane">
      <div className="settings-scroll">
        <div className="settings">
          <SettingsSection title="Computers">
            {state.hosts.map((host) => (
              <SettingRow
                detail={
                  !host.server
                    ? host.name
                    : host.model
                      ? `${host.name}, a server on ${host.model}`
                      : `${host.name}, a server with no model set up`
                }
                key={host.id}
                label={host.self ? "This computer" : host.os}
              />
            ))}
            <PairingSetting pairing={state.pairing} />
            {state.tailscale === "running" ? null : (
              <SettingRow
                detail={tailscaleNotes[state.tailscale]}
                label="Tailscale"
              />
            )}
          </SettingsSection>
          <SettingsSection title="Server">
            <ServerSetting server={self.server} />
          </SettingsSection>
          {cloud ? (
            <SettingsSection
              note="Runs your bots while your computers sleep. It keeps a copy of every bot and your pairing code."
              title="Cloud"
            >
              <CloudSetting state={state} />
            </SettingsSection>
          ) : null}
          {self.server ? (
            <>
              <SettingsSection title="ChatGPT">
                <AccountSetting
                  account={state.chatgpt}
                  note="Runs chat and voice chats, and makes images, on your ChatGPT plan."
                  onSignIn={() => bridge.signIn()}
                  onSignOut={() => bridge.signOut()}
                />
              </SettingsSection>
              <SettingsSection title="Grok">
                <AccountSetting
                  account={state.grok}
                  note="Runs chat on your Grok subscription."
                  onSignIn={() => bridge.signInGrok()}
                  onSignOut={() => bridge.signOutGrok()}
                />
              </SettingsSection>
              <SettingsSection title="Your models">
                <OwnModelSettings ownModels={state.ownModels} />
              </SettingsSection>
              <SettingsSection
                note="Any one is enough, and more than one can be set: each list uses the first one that's set up."
                title="Order"
              >
                <ModelOrders
                  chatgpt={state.chatgpt}
                  grok={state.grok}
                  ownModels={state.ownModels}
                />
              </SettingsSection>
              <SettingsSection title="Screen">
                <MultidesktopSetting multidesktop={state.multidesktop} />
              </SettingsSection>
              <SettingsSection title="Messages">
                <ImessageSetting imessage={state.imessage} />
              </SettingsSection>
              <SettingsSection title="Browser">
                <ChromeSetting chrome={state.chrome} />
              </SettingsSection>
              <SettingsSection title="Multiwork">
                <MultiworkSetting multiwork={state.multiwork} />
              </SettingsSection>
            </>
          ) : null}
          <SettingsSections onSelect={onSelect} state={state} />
          <SettingsSection title="Updates">
            <ChannelSetting channel={state.channel} />
          </SettingsSection>
          <FlagSettings />
          <SettingsSection title="Privacy">
            <AnalyticsSetting on={state.analytics} />
          </SettingsSection>
        </div>
      </div>
    </div>
  );
};
