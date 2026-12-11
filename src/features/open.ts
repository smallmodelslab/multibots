// Opens a bot's conversation from anywhere in the window, as the sidebar
// does, such as from a message another bot sent.
type Open = (botId: string) => void;
let open: Open = () => {};

export const openBot: Open = (botId) => open(botId);

// The window, which shows the bot asked for.
export const onOpenBot = (listener: Open) => {
  open = listener;
  return () => {
    open = () => {};
  };
};
