/**
 * Minimal console config so ConsoleFrameworkModule.register() passes.
 * `ansi: "auto"` matters to the spawned-command tests: their pipes are not
 * TTYs, so command output arrives free of colour escapes and can be
 * asserted on as plain text.
 */
export const consoleConfig = {
    ansi: "auto" as const,
    interactive: true,
    banner: true,
};
