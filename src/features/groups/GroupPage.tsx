import type { PaneProps } from "../feature";
import { GroupChat } from "./GroupChat";
import { NewGroup } from "./NewGroup";

export default function GroupPage({
  onOpenDetails,
  onPlace,
  place,
  state,
}: PaneProps & { onOpenDetails: () => void }) {
  return place === null ? (
    <NewGroup onPlace={onPlace} />
  ) : (
    <GroupChat
      groupId={place}
      onOpenDetails={onOpenDetails}
      onPlace={onPlace}
      state={state}
    />
  );
}
