/**
 * What a served application or a queue worker does when a promise is
 * rejected and nothing handles it, set by `app.unhandledRejections`:
 *
 * - `Log`: the rejection is logged as an error and the process continues.
 * - `Exit`: the rejection is a fatal failure, as an uncaught exception
 *   always is. It is logged as fatal, the process shuts down gracefully,
 *   and it exits with code 1.
 */
export const UnhandledRejectionPolicy = {
    Log: "log",
    Exit: "exit",
} as const;

export type UnhandledRejectionPolicy = typeof UnhandledRejectionPolicy[keyof typeof UnhandledRejectionPolicy];
