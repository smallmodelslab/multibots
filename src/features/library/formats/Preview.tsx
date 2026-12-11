import "./formats.css";
import {
  Component,
  lazy,
  Suspense,
  useDeferredValue,
  useState,
  type ReactNode,
} from "react";

import { Spinner } from "@/features/ui/spinner";
import { damaged, Unreadable } from "./bytes";
import type { PreviewFile } from "./file";
import { formatOf, type Format } from "./kinds";

export type { PreviewFile } from "./file";

// Each format's renderer loads when the first file of its kind is opened.
const views = {
  email: lazy(() => import("./Email")),
  html: lazy(() => import("./Html")),
  markdown: lazy(() => import("./MarkdownFile")),
  notebook: lazy(() => import("./Notebook")),
  pdf: lazy(() => import("./Pdf")),
  sheet: lazy(() => import("./Sheet")),
  slides: lazy(() => import("./Slides")),
  text: lazy(() => import("./Text")),
  word: lazy(() => import("./Word")),
};

const isDocument = (format: Format | null): format is keyof typeof views =>
  format !== null && format in views;

/** A document, filling its parent and scrolling inside it. Draws nothing for
    images, audio, video and what has no preview. */
export function Preview({ file }: { file: PreviewFile }) {
  const format = formatOf(file.name, file.type);
  return isDocument(format) ? (
    <Document file={file} format={format} key={file.url} />
  ) : null;
}

function Document({
  file,
  format,
}: {
  file: PreviewFile;
  format: keyof typeof views;
}) {
  const [ready, setReady] = useState(false);
  // Deferred, so loading it isn't a fallback shown: React keeps those up for
  // 300 ms. The spinner is there either way.
  const View = useDeferredValue(views[format], null);
  return (
    <div className="preview">
      <Catch onFailure={() => setReady(true)}>
        <Suspense>
          {View && <View file={file} onReady={() => setReady(true)} />}
        </Suspense>
      </Catch>
      <div className={ready ? "preview-loading is-done" : "preview-loading"}>
        <Spinner spinning={!ready} />
      </div>
    </div>
  );
}

// What can't be read says so in place of the document.
class Catch extends Component<
  { children: ReactNode; onFailure: () => void },
  { error?: unknown }
> {
  override state: { error?: unknown } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override componentDidCatch() {
    this.props.onFailure();
  }

  override render() {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    return (
      <p className="preview-failure" role="alert">
        {error instanceof Unreadable ? error.message : damaged}
      </p>
    );
  }
}
