import type { ReactNode } from "react";

import { describeSchedule } from "../../shared/schedule";
import { scheduleIn, type Template } from "../../shared/features/templates";
import { SquircleAvatar, useAvatar } from "../avatars/SquircleAvatar";
import "./templates.css";

const Part = ({ children, title }: { children: ReactNode; title: string }) => (
  <section className="template-part">
    <h4>{title}</h4>
    {children}
  </section>
);

// All a template holds, as it was written: to look over before sharing a bot,
// and before adding one.
export const Contents = ({
  template: { appearance, instructions, name, routines, skills },
}: {
  template: Template;
}) => {
  const avatar = useAvatar(appearance);
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  return (
    <div className="template">
      <header className="template-head">
        <SquircleAvatar controller={avatar} label="" size={44} />
        <span>{name}</span>
      </header>
      <div className="template-scroll" tabIndex={0}>
        <Part title="Instructions">
          <p>{instructions.trim() || "None"}</p>
        </Part>
        {routines.length ? (
          <Part title="Routines">
            {routines.map(({ instructions, schedule, title }, index) => (
              <div key={index}>
                <strong>{title}</strong>
                <span className="template-note">
                  {describeSchedule(scheduleIn(schedule, timeZone), null)}
                </span>
                <p>{instructions}</p>
              </div>
            ))}
          </Part>
        ) : null}
        {skills.length ? (
          <Part title="Skills">
            {skills.map(({ content, description, name }, index) => (
              <div key={index}>
                <strong>{name}</strong>
                <p>{description}</p>
                <details>
                  <summary>What it says</summary>
                  <p>{content}</p>
                </details>
              </div>
            ))}
          </Part>
        ) : null}
      </div>
    </div>
  );
};
