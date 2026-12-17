// What the runtime uses of Bun's own modules, which it runs on.
declare module "bun:ffi" {
  export const FFIType: { i32: number };
  export function dlopen<
    Symbols extends Record<string, { args: number[]; returns: number }>,
  >(
    path: string,
    symbols: Symbols,
  ): { symbols: { [Name in keyof Symbols]: (...args: number[]) => number } };
}
declare module "bun:test" {
  export const mock: {
    module: (id: string, factory: () => Record<string, unknown>) => void;
  };
}
