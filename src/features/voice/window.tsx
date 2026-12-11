import { lazy, Suspense, type ComponentType } from "react";

import type { ChatCard, MemoCard } from "../../shared/features/voice";
import type { CardProps, WindowFeature } from "../feature";
import { DictateButton } from "./DictateButton";

const load = () => import("./Card");

// A card keeps its line's height while its look is on its way.
const held = <D,>(Look: ComponentType<CardProps<D>>) =>
  function VoiceCard(props: CardProps<D>) {
    return (
      <Suspense
        fallback={
          <div className="agent-bubble voice-card">
            <div className="voice-row" />
          </div>
        }
      >
        <Look {...props} />
      </Suspense>
    );
  };

export const voiceWindow: WindowFeature = {
  // The composer's own: pressed, it starts or stops; held, it stops on
  // letting go.
  actions: [{ id: "voice.dictate", keys: ["mod+d"], label: "Voice input" }],
  cards: {
    memo: held<MemoCard>(lazy(async () => ({ default: (await load()).Memo }))),
    voiceChat: held<ChatCard>(
      lazy(async () => ({ default: (await load()).VoiceChat })),
    ),
  },
  composer: DictateButton,
  name: "voice",
  settings: lazy(async () => ({
    default: (await import("./MicrophoneSetting")).MicrophoneSetting,
  })),
};
