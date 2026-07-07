import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";

/**
 * The `console.*` config namespace read from userland
 * `config/console.ts`. All three keys are required (fail-loud at boot
 * via `ConsoleFrameworkModule`); the per-invocation global flags
 * always beat these deployment-shaped defaults.
 */
export type ConsoleConfigShape = {
    /** ANSI colour policy; `--ansi` / `--no-ansi` win per invocation. */
    readonly ansi: AnsiMode;
    /** Master interactivity default; `-n` and non-TTY streams always force off. */
    readonly interactive: boolean;
    /** Whether the framework banner renders on bare `voltis` / `voltis list`. */
    readonly banner: boolean;
};

/**
 * The bootless tier (build, compile, key:generate, key:rotate) runs
 * before any config tree exists, so it uses these defaults by design.
 */
export const defaultConsoleConfig: ConsoleConfigShape = {
    ansi: AnsiMode.Auto,
    interactive: true,
    banner: true,
};
