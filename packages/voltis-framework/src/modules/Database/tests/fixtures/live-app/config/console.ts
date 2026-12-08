/**
 * Minimal console config so ConsoleFrameworkModule.register() passes.
 * `ansi: "auto"` matters to the spawned-serve tests: their pipes are
 * not TTYs, so the startup box arrives free of colour escapes and can
 * be asserted on as plain text.
 */
export const consoleConfig = {
    ansi: "auto" as const,
    interactive: true,
    banner: true,
};
