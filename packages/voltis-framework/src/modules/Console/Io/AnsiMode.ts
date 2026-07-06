/**
 * ANSI colour policy for console output.
 *
 * `Auto` enables colour only when the output stream is a TTY, and the
 * environment applies on top: the `NO_COLOR` convention and chalk's
 * capability detection (`TERM=dumb`) both veto colour via
 * `ConsoleEnvironmentPolicy`. `Always` / `Never` force it either way;
 * the `--ansi` / `--no-ansi` global flags always beat the configured
 * mode for a single invocation.
 */
export const AnsiMode = {
    Auto: "auto",
    Always: "always",
    Never: "never",
} as const;

export type AnsiMode = (typeof AnsiMode)[keyof typeof AnsiMode];
