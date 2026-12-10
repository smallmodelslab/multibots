import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import {
  draftHolds,
  draftOutcome,
  undecided,
  withDecided,
  type Bot,
  type BotDetail,
  type Draft,
} from "@wrkrsh/multibots-runtime";
import { showError } from "./actions";
import { botKey, call, store, useBot, useComputers } from "./data";
import { colors } from "./ui";

const Choice = ({
  deciding,
  held,
  label,
  onPress,
  primary = false,
}: {
  // A server has yet to take what the user chose.
  deciding: boolean;
  // Why it cannot be pressed now.
  held: string | null;
  label: string;
  onPress: () => void;
  primary?: boolean;
}) => (
  <Pressable
    accessibilityHint={held ?? undefined}
    accessibilityRole="button"
    disabled={deciding || held !== null}
    hitSlop={{ bottom: 6, top: 6 }}
    onPress={onPress}
    style={({ pressed }) => ({
      backgroundColor: primary ? colors.blue : "transparent",
      borderRadius: 17,
      opacity: deciding || held !== null ? 0.4 : pressed ? 0.6 : 1,
      paddingHorizontal: 14,
      paddingVertical: 7,
    })}
  >
    <Text
      style={{
        color: primary ? "#FFFFFF" : colors.blue,
        fontSize: 15,
        fontWeight: "600",
      }}
    >
      {label}
    </Text>
  </Pressable>
);

// A text the bot wrote for the user to send from their Messages: to whom,
// what it says, and whether to send it, then what came of that.
export const DraftCard = ({
  bot: { id },
  draft,
  fill,
  messageId,
}: {
  bot: Pick<Bot, "id">;
  draft: Draft;
  fill: string;
  messageId: string;
}) => {
  const { cloud, hosts } = useComputers();
  const { bot } = useBot(id);
  const [deciding, setDeciding] = useState(false);
  // The card says what the user chose only once a server has it.
  const decide = async (send: boolean) => {
    setDeciding(true);
    try {
      await call({ botId: id, messageId, send, type: "draft.decide" });
      store.patch<BotDetail | null>(
        botKey(id),
        (detail) => detail && withDecided(detail, messageId, draft, send),
      );
    } catch (error) {
      void store.refresh(botKey(id));
      showError(error);
    } finally {
      setDeciding(false);
    }
  };
  const outcome = draftOutcome(draft);
  const { decline, send } = draftHolds(
    draft,
    { server: bot?.server ?? "" },
    cloud ? [...hosts, cloud] : hosts,
  );
  return (
    <View
      style={{
        backgroundColor: fill,
        borderCurve: "continuous",
        borderRadius: 20,
        gap: 3,
        minWidth: 240,
        paddingHorizontal: 14,
        paddingVertical: 10,
      }}
    >
      <Text
        style={{ color: colors.secondary, fontSize: 13, fontWeight: "600" }}
      >
        iMessage to {draft.to}
        {outcome ? ` · ${outcome}` : null}
      </Text>
      {draft.address && draft.address !== draft.to ? (
        <Text style={{ color: colors.secondary, fontSize: 13 }}>
          {draft.address}
        </Text>
      ) : null}
      <Text
        style={{
          color: draft.state === "notSent" ? colors.secondary : colors.label,
          fontSize: 17,
          lineHeight: 22,
        }}
      >
        {draft.text}
      </Text>
      {undecided(draft) ? (
        <>
          {draft.error ? (
            <Text style={{ color: colors.red, fontSize: 13, lineHeight: 18 }}>
              Not sent: {draft.error}
            </Text>
          ) : null}
          {send ? (
            <Text
              style={{ color: colors.secondary, fontSize: 13, lineHeight: 18 }}
            >
              {send}
            </Text>
          ) : null}
          <View
            style={{
              flexDirection: "row",
              gap: 4,
              justifyContent: "flex-end",
              paddingTop: 6,
            }}
          >
            <Choice
              deciding={deciding}
              held={decline}
              label="Don't send"
              onPress={() => void decide(false)}
            />
            <Choice
              deciding={deciding}
              held={send}
              label={draft.error ? "Send again" : "Send"}
              onPress={() => void decide(true)}
              primary
            />
          </View>
        </>
      ) : null}
    </View>
  );
};
