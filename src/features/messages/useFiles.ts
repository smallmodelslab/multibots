import { useState, type DragEvent } from "react";

import { bytes } from "@/lib/utils";
import { uploadLimits } from "@wrkrsh/multibots-runtime";
import type { ComposerChip } from "../shell/Composer";
import { toastError } from "../shell/Toasts";

// Files picked, pasted or dropped on a conversation (`dropTarget`), going out
// with the next message, each a chip of its composer.
export const useFiles = () => {
  const [files, setFiles] = useState<File[]>([]);
  const [dropping, setDropping] = useState(false);
  const addFiles = (picked: File[]) => {
    const fitting = picked.filter((file) => {
      if (file.size <= uploadLimits.bytes) return true;
      toastError(`${file.name} is larger than 25 MB.`);
      return false;
    });
    setFiles((current) => {
      const next = [...current, ...fitting];
      if (next.length > uploadLimits.count)
        toastError(`A message carries at most ${uploadLimits.count} files.`);
      return next.slice(0, uploadLimits.count);
    });
  };
  const chips: ComposerChip[] = files.map((file, index) => ({
    detail: bytes(file.size),
    image: file.type.startsWith("image/") ? { blob: file } : undefined,
    key: `${index}:${file.name}`,
    name: file.name,
    onRemove: () =>
      setFiles((current) => current.filter((other) => other !== file)),
  }));
  const dropTarget = {
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null))
        setDropping(false);
    },
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDropping(true);
    },
    onDrop: (event: DragEvent) => {
      setDropping(false);
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      addFiles(Array.from(event.dataTransfer.files));
    },
  };
  return { addFiles, chips, dropping, dropTarget, files, setFiles };
};
