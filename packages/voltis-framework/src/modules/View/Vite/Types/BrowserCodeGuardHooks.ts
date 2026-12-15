import type { Plugin } from "vite";

/**
 * The hooks that run `BrowserImportGuard` inside Vite, which the
 * `voltis()` plugin carries for a page's bundle and the plugin given to
 * Vite's worker builds carries for a worker's.
 */
export type BrowserCodeGuardHooks = Required<Pick<Plugin, "resolveId" | "transform" | "generateBundle">>;
