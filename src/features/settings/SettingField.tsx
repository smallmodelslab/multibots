import type { ReactNode } from "react";

// One field of a setting's form, its label beside it.
export const SettingField = ({
  children,
  id,
  label,
}: {
  children: ReactNode;
  id: string;
  label: string;
}) => (
  <div className="setting-row">
    <label className="setting-label" htmlFor={id}>
      {label}
    </label>
    <div className="setting-detail">{children}</div>
  </div>
);
