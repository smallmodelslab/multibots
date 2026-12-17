# Multibots runtime

What a GUI needs to use the Multibots runtime, the background program that
keeps and runs the user's bots (`multibots/src/runtime` in the monorepo): the
Multibots app uses it, and Multiwork's web views read a bot's drafts with its
types.

- `@wrkrsh/multibots-runtime`: the protocol's types, what a GUI asks
  (`Runtime`) and hears (`RuntimeEvents`), and its version.
- `@wrkrsh/multibots-runtime/connect`: the data folder, and `Connection`,
  which talks to its runtime over a private local socket (a named pipe on
  Windows) with the token only the user reads.
- `@wrkrsh/multibots-runtime/install`: `ensureRuntime`, which connects to the
  runtime, starting the installed one, or first installing it from the
  release catalog, and has a runtime of an older protocol update.

The monorepo's `packages/multibots-runtime` is the source; `multibots/packages`
keeps a copy, as for the other shared packages.

```sh
bun install
bun run format:check && bun run lint && bun run typecheck && bun run test && bun run build
```
