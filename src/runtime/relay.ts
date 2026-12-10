// Where Multibots is on the internet (relay/): the webhooks' relay, and
// Multibots Cloud.
export const relay = (
  process.env.MULTIBOTS_RELAY ?? "https://hooks.wrkrsh.com"
).replace(/\/+$/, "");
