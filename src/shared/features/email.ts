// The bots' email address (src/runtime/features/email.ts), as the runtime,
// the window and the relay (relay/src/mail.ts) share it.

// What a name may be, before the @: small letters, digits, dots, hyphens and
// underscores, beginning and ending with a letter or a digit.
const named = /^[a-z0-9]+(?:[._-]+[a-z0-9]+)*$/;
export const longestName = 64;
// What would pass for us or for someone answering for the domain, as a whole
// name or a part of one.
const reserved = new Set(
  "abuse account accounts admin administrator anthropic billing contact help helpdesk hostmaster info legal mailer mod moderator mold multibots multifactory multiwork noreply official openai openbots owner payments postmaster press privacy relay root sales security smallmodelslab staff support system team unsubscribe verify webmaster wrkrsh".split(
    " ",
  ),
);

// Why a name can't be had, or null.
export const nameFault = (name: string) =>
  !name
    ? "Type a name."
    : name.length > longestName
      ? `A name has at most ${longestName} characters.`
      : !named.test(name) || name.includes("..")
        ? "Use lowercase letters, digits, dots, hyphens and underscores, with a letter or digit at each end."
        : name.split(/[._-]+/).some((part) => reserved.has(part)) ||
            reserved.has(name.replace(/[._-]+/g, ""))
          ? "That name is reserved."
          : null;

// An alias, after a plus: yourname+alias@….
export const aliased = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// The limits of one email, sent.
export const mostRecipients = 50;
export const mostFiles = 10;
export const mostBytes = 10 * 1024 * 1024;

// What windows ask of the feature.
export type EmailState = {
  // The user's address, once they claimed or linked one, and whether its
  // mail is at the user's own Resend.
  address: string | null;
  resend: boolean;
  // The domain a new one is at, null while the relay has none or can't be
  // reached, which `error` says; and why the user can't claim one now, or
  // null.
  domain: string | null;
  closed: string | null;
  error: string | null;
};
export type EmailCommands = {
  state: { input: null; result: EmailState };
  claim: { input: { name: string }; result: { address: string } };
  linkResend: {
    input: { key: string; address: string };
    result: { address: string };
  };
};

// What the card that asks to claim an address holds.
export type ClaimCard = { address: string; name: string };
