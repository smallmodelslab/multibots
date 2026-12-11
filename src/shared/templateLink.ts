// Where a bot shared as a copy is seen and added from: its page on multibots.ca
// (site/template.ts), or wherever a runtime in development has it.
export const templateLink = (id: string) =>
  `${(process.env.MULTIBOTS_SITE ?? "https://multibots.ca").replace(/\/+$/, "")}/bots/${id}`;
