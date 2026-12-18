import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import type { CopyDraft } from "../../src/shared/features/drafts";
import { showError } from "./actions";
import { colors, Icon } from "./ui";

export const CopyDraftCard = ({
  draft,
  fill,
}: {
  draft: CopyDraft;
  fill: string;
}) => {
  const [text, setText] = useState(draft.body);
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const body = { color: colors.label, fontSize: 17, lineHeight: 22 };
  return (
    <View
      style={{ backgroundColor: fill, borderRadius: 18, padding: 14, gap: 12 }}
    >
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <Icon name="doc" size={17} />
        <Text style={{ ...body, fontWeight: "600", flexShrink: 1 }}>
          {draft.title}
        </Text>
      </View>
      {draft.destination ? (
        <Text style={{ color: colors.secondary }}>
          For: {draft.destination}
        </Text>
      ) : null}
      {editing ? (
        <TextInput
          autoFocus
          multiline
          accessibilityLabel={draft.title}
          value={text}
          onChangeText={setText}
          style={{ ...body, minWidth: 160, padding: 0 }}
        />
      ) : (
        <Text selectable style={body}>
          {text}
        </Text>
      )}
      <View
        style={{ flexDirection: "row", justifyContent: "flex-end", gap: 24 }}
      >
        <Pressable hitSlop={8} onPress={() => setEditing(!editing)}>
          <Text style={{ ...body, color: colors.blue }}>
            {editing ? "Done" : "Edit"}
          </Text>
        </Pressable>
        <Pressable
          hitSlop={8}
          onPress={() =>
            Clipboard.setStringAsync(text).then(
              () => setCopied(text),
              showError,
            )
          }
        >
          <Text style={{ ...body, color: colors.blue, fontWeight: "600" }}>
            {copied === text ? "Copied" : "Copy"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
};
