/**
 * ANSI colour policy for console output.
 *
 * `Auto` enables colour only when the output stream is a TTY (chalk's
 * own environment detection — including `NO_COLOR` — applies on top).
 * `Always` / `Never` force it either way; the `--ansi` / `--no-ansi`
 * global flags always beat the configured mode for a single invocation.
 */
export const AnsiMode = {
    Auto: "auto",
    Always: "always",
    Never: "never",
} as const;

export type AnsiMode = (typeof AnsiMode)[keyof typeof AnsiMode];
