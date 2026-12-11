import "./library.css";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/utils";

// What a card of the library's says: its picture or icon, its name, and a
// line about it.
export const CardFace = ({
  about,
  mark,
  name,
}: {
  about: ReactNode;
  mark: ReactNode;
  name: string;
}) => (
  <>
    <span aria-hidden="true" className="result-card-mark">
      {mark}
    </span>
    <span className="result-card-words">
      <span className="result-card-name">{name}</span>
      <span className="result-card-about">{about}</span>
    </span>
  </>
);

// One that opens something here.
export const CardButton = ({
  className,
  ...props
}: ComponentProps<"button">) => (
  <button
    className={cn("result-card glow", className)}
    type="button"
    {...props}
  />
);
