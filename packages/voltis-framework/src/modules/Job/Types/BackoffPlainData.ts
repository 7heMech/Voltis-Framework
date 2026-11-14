/** A `Backoff` as plain data, in the form a queued job's row stores it. */
export type BackoffPlainData =
    | { readonly kind: "fixed"; readonly everyMs: number }
    | { readonly kind: "exponential"; readonly fromMs: number; readonly upToMs: number };
