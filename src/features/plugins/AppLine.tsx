import { useState } from "react";

import { Overflowing } from "../shell/Hint";
import "./plugins.css";

const AppLogo = ({ logo, name }: { logo: string | null; name: string }) => {
  const [broken, setBroken] = useState(false);
  return logo && !broken ? (
    <img
      alt=""
      className="plugin-logo"
      draggable={false}
      onError={() => setBroken(true)}
      src={logo}
    />
  ) : (
    <span aria-hidden className="plugin-logo is-letter">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
};

// An app, by its logo and name, or its letter without one, with where it
// stands under the name.
export const AppLine = ({
  logo,
  name,
  status,
}: {
  logo: string | null;
  name: string;
  status: { text: string; problem?: boolean } | null;
}) => (
  <span className="plugin-line">
    <AppLogo logo={logo} name={name} />
    <span className="plugin-text">
      <span className="plugin-name">{name}</span>
      {status ? (
        <Overflowing
          className={
            status.problem ? "plugin-status is-problem" : "plugin-status"
          }
        >
          {status.text}
        </Overflowing>
      ) : null}
    </span>
  </span>
);
