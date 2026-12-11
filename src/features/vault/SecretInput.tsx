import type { ComponentProps, KeyboardEvent } from "react";

// What the user types or pastes, shown as dots. Unlike a password field, it
// keeps the lines of a key file; Enter sends the form, as in any field.
export const SecretInput = (
  props: Omit<ComponentProps<"textarea">, "onKeyDown">,
) => (
  <textarea
    autoComplete="off"
    rows={1}
    spellCheck={false}
    {...props}
    className="vault-secret"
    onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }}
  />
);
