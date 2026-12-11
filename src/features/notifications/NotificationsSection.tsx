import { useEffect, useState, type ReactNode } from "react";

import type { Bot } from "@wrkrsh/multibots-runtime";
import { notifies } from "../../shared/features/notifications";
import { messageOf, useFeatureHold } from "../data";
import { Section } from "../bots/Section";
import { Hint } from "../shell/Hint";
import { toastError } from "../shell/Toasts";
import { Switch } from "../ui/switch";
import { notifications } from "./window";

const label = "When it answers or needs you";

// Whether the user is told when the bot answers or waits for them, on the
// computer they are at.
const NotificationsSection = ({ bot }: { bot: Bot }) => {
  const hold = useFeatureHold("notifications");
  return (
    <Section title="Notifications">
      {hold ? (
        <Row>
          <Hint label={hold}>
            <Switch
              aria-disabled
              aria-label={label}
              checked
              className="cursor-not-allowed opacity-50"
              readOnly
            />
          </Hint>
        </Row>
      ) : (
        <Turn bot={bot} />
      )}
    </Section>
  );
};

const Row = ({ children }: { children: ReactNode }) => (
  <div className="flex items-center justify-between gap-3">
    {label}
    {children}
  </div>
);

const Turn = ({ bot }: { bot: Bot }) => {
  const kept = notifications.use("get", null);
  const on = notifies(kept ?? {}, bot.id);
  // What the user turned it to, until the servers say the same.
  const [turned, setTurned] = useState<boolean | null>(null);
  useEffect(() => {
    if (on === turned) setTurned(null);
  }, [on, turned]);
  return (
    <Row>
      <Switch
        aria-label={label}
        checked={turned ?? on}
        onCheckedChange={(next) => {
          setTurned(next);
          notifications
            .call("turn", { botId: bot.id, on: next })
            .catch((error: unknown) => {
              setTurned(null);
              toastError(messageOf(error));
            });
        }}
      />
    </Row>
  );
};

export default NotificationsSection;
