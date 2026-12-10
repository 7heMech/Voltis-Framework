/**
 * How a failure escaped every handler:
 *
 * - `UncaughtException`: code the runtime called directly threw, such as a
 *   timer's callback or an event listener.
 * - `UnhandledRejection`: a promise was rejected, and nothing awaited it or
 *   caught the rejection.
 */
export const UncaughtFailureOrigin = {
    UncaughtException: "uncaught-exception",
    UnhandledRejection: "unhandled-rejection",
} as const;

export type UncaughtFailureOrigin = typeof UncaughtFailureOrigin[keyof typeof UncaughtFailureOrigin];
