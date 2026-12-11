import base from "@jitl/quickjs-wasmfile-release-sync";
import { newVariant } from "quickjs-emscripten-core";

// By its path, as wrangler takes a file for WebAssembly by how its name ends.
import wasmModule from "../../../node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm";

// QuickJS as a Worker runs it, which takes WebAssembly only from a file of
// its own bundle.
export default newVariant(base, { wasmModule });

// A Worker's clock stands still while code runs, so the code is counted:
// this is a second or two of it. All of Multibots Cloud has 128 MB.
export const limits = { asked: 4000, memory: 48 * 1024 * 1024 };
