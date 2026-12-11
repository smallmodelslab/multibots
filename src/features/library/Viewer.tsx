import { Dialog } from "@base-ui/react/dialog";
import { CopyIcon, DownloadIcon } from "lucide-react";
import { useRef, useState } from "react";

import { bytes } from "@/lib/utils";
import { messageOf } from "../data";
import { Hint, Overflowing } from "../shell/Hint";
import { CloseIcon, ExternalIcon } from "../shell/icons";
import { toastError } from "../shell/Toasts";
import { Button } from "../ui/button";
import { formatOf } from "./formats/kinds";
import { Preview } from "./formats/Preview";
import { iconOf } from "./kinds";
import type { Viewed } from "./viewing";

const act = (done: () => Promise<unknown>) =>
  void done().catch((error: unknown) => toastError(messageOf(error)));

// What the window can't draw, with what can.
const Plain = ({ file, says }: { file: Viewed; says: string }) => {
  const Icon = iconOf(file.name, file.type);
  return (
    <div className="viewer-plain">
      <Icon aria-hidden size={32} strokeWidth={1.25} />
      {says}
      {file.open ? (
        <Button onClick={() => act(file.open!)} size="sm" variant="secondary">
          Open
        </Button>
      ) : null}
    </div>
  );
};

const Content = ({ file }: { file: Viewed }) => {
  const [failed, setFailed] = useState(false);
  const format = formatOf(file.name, file.type);
  const onError = () => setFailed(true);
  if (failed) return <Plain file={file} says="This file can’t be shown." />;
  if (format === "image")
    return (
      <div className="viewer-media">
        <img alt={file.name} onError={onError} src={file.url} />
      </div>
    );
  if (format === "video")
    return (
      <div className="viewer-media">
        <video autoPlay controls onError={onError} src={file.url} />
      </div>
    );
  if (format === "audio")
    return (
      <div className="viewer-media">
        <audio autoPlay controls onError={onError} src={file.url} />
      </div>
    );
  return format ? (
    <Preview file={file} />
  ) : (
    <Plain file={file} says="This kind of file has no preview." />
  );
};

// A file over the window: its preview, under its name and what can be done
// with it.
const Viewer = ({
  file,
  onClose,
  onClosed,
  open,
}: {
  file: Viewed;
  onClose: () => void;
  onClosed: () => void;
  open: boolean;
}) => {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root
      onOpenChange={(next) => next || onClose()}
      onOpenChangeComplete={(next) => next || onClosed()}
      open={open}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="viewer-backdrop" />
        <Dialog.Popup className="viewer" initialFocus={popup} ref={popup}>
          <header className="viewer-head">
            <Dialog.Title className="viewer-title">
              <Overflowing className="viewer-name">{file.name}</Overflowing>
            </Dialog.Title>
            <span className="viewer-size">{bytes(file.size)}</span>
            {file.copy ? (
              <Hint label="Copy">
                <button
                  aria-label="Copy"
                  className="icon-button"
                  onClick={() => act(file.copy!)}
                  type="button"
                >
                  <CopyIcon aria-hidden size={16} strokeWidth={1.5} />
                </button>
              </Hint>
            ) : null}
            <Hint label="Save">
              <button
                aria-label="Save"
                className="icon-button"
                onClick={() => act(file.save)}
                type="button"
              >
                <DownloadIcon aria-hidden size={16} strokeWidth={1.5} />
              </button>
            </Hint>
            {file.open ? (
              <Hint label="Open in its app">
                <button
                  aria-label="Open in its app"
                  className="icon-button"
                  onClick={() => act(file.open!)}
                  type="button"
                >
                  <ExternalIcon />
                </button>
              </Hint>
            ) : null}
            <Hint label="Close" shortcut="Esc">
              <Dialog.Close aria-label="Close" className="icon-button">
                <CloseIcon />
              </Dialog.Close>
            </Hint>
          </header>
          <div className="viewer-content">
            <Content file={file} key={file.url} />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
export default Viewer;
