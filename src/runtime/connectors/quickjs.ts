// QuickJS as a computer runs it. Multibots Cloud's is
// ./quickjs.workerd.ts, which package.json's `imports` gives it.
export { default } from "@jitl/quickjs-singlefile-mjs-release-sync";

// The memory the code may take, and how often QuickJS asks whether it may go
// on before it is stopped, where the clock doesn't stop it first.
export const limits = { asked: Infinity, memory: 256 * 1024 * 1024 };
