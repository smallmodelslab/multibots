import { Component, type ReactNode } from "react";

import { serializeError } from "@wrkrsh/client-log";

import { bridge, messageOf } from "../data";
import { Failure } from "./Failure";

// A part of the window that fails to show says why in its place, with Try
// again, and leaves the rest of the window as it was.
export class Contained extends Component<
  { children: ReactNode },
  { failure: string | null }
> {
  override state = { failure: null as string | null };
  static getDerivedStateFromError = (error: unknown) => ({
    failure: messageOf(error),
  });
  override componentDidCatch(error: unknown) {
    bridge.reportError(serializeError(error));
  }
  override render() {
    const { failure } = this.state;
    return failure === null ? (
      this.props.children
    ) : (
      <div className="contained-failure" role="alert">
        <strong>This part of Multibots couldn't be shown</strong>
        <Failure
          message={failure}
          onRetry={async () => this.setState({ failure: null })}
        />
      </div>
    );
  }
}
