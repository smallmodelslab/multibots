// The system's own time zone.
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// A time as a bot reads it, in the user's time zone with its offset, wherever
// its server is.
export const timeIn = (timeZone: string, at: number) =>
  new Date(at).toLocaleString("en-US", {
    day: "numeric",
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    month: "long",
    second: "2-digit",
    timeZone,
    timeZoneName: "longOffset",
    weekday: "long",
    year: "numeric",
  });
