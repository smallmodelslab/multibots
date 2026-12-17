import { TriangleAlert } from "lucide-react";

import { Button } from "@/features/ui/button";

// Shown above a conversation's composer when the host has no model set up.
export const ModelNotice = ({
  message,
  onSettings,
}: {
  message: string;
  onSettings?: () => void;
}) => (
  <div
    className="mx-auto mb-2 flex w-[calc(100%-48px)] max-w-[712px] flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-[color-mix(in_srgb,var(--warning-text)_20%,transparent)] bg-(--warning-bg) px-3.5 py-2.5 text-[13px] text-(--warning-text)"
    role="status"
  >
    <span className="flex min-w-0 items-center gap-2">
      <TriangleAlert
        aria-hidden
        className="shrink-0"
        size={16}
        strokeWidth={1.75}
      />
      <span>{message}</span>
    </span>
    {onSettings ? (
      <Button onClick={onSettings} size="sm" type="button" variant="outline">
        Open Settings
      </Button>
    ) : null}
  </div>
);
