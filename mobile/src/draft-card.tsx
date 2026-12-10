import { Pressable, Text, View } from "react-native";

import {
  draftHolds,
  draftOutcome,
  undecided,
  type Bot,
  type Draft,
} from "@wrkrsh/multibots-runtime";
import { changeMessages } from "./actions";
import { call, useBot, useComputers } from "./data";
import { colors } from "./ui";

const Choice = ({
  held,
  label,
  onPress,
  primary = false,
}: {
  // Why it cannot be pressed now.
  held: string | null;
  label: string;
  onPress: () => void;
  primary?: boolean;
}) => (
  <Pressable
    accessibilityHint={held ?? undefined}
    accessibilityRole="button"
    disabled={held !== null}
    hitSlop={{ bottom: 6, top: 6 }}
    onPress={onPress}
    style={({ pressed }) => ({
      backgroundColor: primary ? colors.blue : "transparent",
      borderRadius: 17,
      opacity: held === null ? (pressed ? 0.6 : 1) : 0.4,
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
  const { hosts } = useComputers();
  const { bot } = useBot(id);
  const decide = (send: boolean) =>
    changeMessages(
      { id },
      (messages) =>
        messages.map((each) =>
          each.id === messageId
            ? {
                ...each,
                draft: { ...draft, state: send ? "sending" : "notSent" },
              }
            : each,
        ),
      call({ botId: id, messageId, send, type: "draft.decide" }),
    );
  const outcome = draftOutcome(draft);
  const { decline, send } = draftHolds(
    draft,
    { server: bot?.server ?? "" },
    hosts,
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
              held={decline}
              label="Don't send"
              onPress={() => decide(false)}
            />
            <Choice
              held={send}
              label={draft.error ? "Send again" : "Send"}
              onPress={() => decide(true)}
              primary
            />
          </View>
        </>
      ) : null}
    </View>
  );
};
