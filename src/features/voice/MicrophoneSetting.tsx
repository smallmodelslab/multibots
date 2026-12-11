import { useEffect, useState } from "react";

import {
  closeMicrophone,
  microphoneFailure,
  openMicrophone,
  pickedMicrophone,
  pickMicrophone,
  type Microphone,
} from "../microphone";
import { SettingRow } from "../settings/SettingRow";
import { SettingsSection } from "../settings/SettingsSection";
import { Button } from "../ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";

// Chromium lists the system's own choice as a device of its own too.
const system = "default";
const systems = [system, "communications"];

const connected = async () =>
  (await navigator.mediaDevices.enumerateDevices()).filter(
    ({ deviceId, kind }) =>
      kind === "audioinput" && !systems.includes(deviceId),
  );

// The microphone voice chats and dictation listen with on this computer.
export const MicrophoneSetting = () => {
  const [found, setFound] = useState<MediaDeviceInfo[] | null>(null);
  const [picked, setPicked] = useState(pickedMicrophone);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const look = () => void connected().then(setFound);
    look();
    navigator.mediaDevices.addEventListener("devicechange", look);
    return () =>
      navigator.mediaDevices.removeEventListener("devicechange", look);
  }, []);
  // Their names are told only to an app that may use them.
  const unnamed = found?.some(({ label }) => !label) ?? false;
  const allow = async () => {
    setProblem(null);
    try {
      closeMicrophone(await openMicrophone());
      setFound(await connected());
    } catch (error) {
      setProblem(microphoneFailure(error));
    }
  };
  const microphones: Microphone[] = (found ?? []).map(
    ({ deviceId, label }) => ({ id: deviceId, name: label }),
  );
  const away =
    picked && found && !microphones.some(({ id }) => id === picked.id);
  const items = [
    { label: "System default", value: system },
    ...[...microphones, ...(away ? [picked] : [])].map(({ id, name }) => ({
      label: name,
      value: id,
    })),
  ];
  return (
    <SettingsSection title="Voice">
      <SettingRow
        action={
          unnamed ? (
            <Button onClick={() => void allow()} size="sm">
              Allow
            </Button>
          ) : found ? (
            <Select
              items={items}
              onValueChange={(next) => {
                const item = items.find(({ value }) => value === next);
                const microphone =
                  item && item.value !== system
                    ? { id: item.value, name: item.label }
                    : null;
                pickMicrophone(microphone);
                setPicked(microphone);
              }}
              value={picked?.id ?? system}
            >
              <SelectTrigger aria-label="Microphone" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {items.map(({ label, value }) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null
        }
        detail={
          problem ? (
            <span className="text-destructive" role="alert">
              {problem}
            </span>
          ) : unnamed ? (
            "Allow the microphone to pick one"
          ) : away ? (
            `${picked.name} isn't connected, so the system's is used`
          ) : found && !found.length ? (
            "No microphone is connected"
          ) : (
            "For voice chats and dictation"
          )
        }
        label="Microphone"
      />
    </SettingsSection>
  );
};
