import type { Connector } from "../../shared/features/connectors";
import { AppTile } from "../plugins/AppTile";
import {
  cancel,
  connect,
  disconnect,
  logoOf,
  standing,
  useAttempts,
} from "./connectors";
import { FinishSignIn } from "./FinishSignIn";

// A connector on the Plugins page. The × stops a sign-in under way, else
// signs out, and removes one the user added.
export const ConnectorTile = ({ connector }: { connector: Connector }) => {
  const { catalog, id, name, status } = connector;
  const asking = useAttempts()[id]?.asking ?? false;
  return (
    <AppTile
      logo={logoOf(id)}
      name={name}
      onClick={status === "connected" ? null : () => void connect(id)}
      remove={
        status === "connecting"
          ? { label: "Cancel", onClick: () => void cancel(id) }
          : !catalog
            ? { label: "Remove", onClick: () => void disconnect(id) }
            : status === "notConnected"
              ? null
              : { label: "Disconnect", onClick: () => void disconnect(id) }
      }
      status={standing(connector, asking)}
    >
      <FinishSignIn connector={connector} />
    </AppTile>
  );
};
