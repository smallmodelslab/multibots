// What windows ask of routines beside `routine.enable` and
// `routine.webhook`, which releases before this feature have.
export type TriggersCommands = {
  // Runs one now, for real.
  test: { input: { routineId: string }; result: null };
  delete: { input: { routineId: string }; result: null };
};
