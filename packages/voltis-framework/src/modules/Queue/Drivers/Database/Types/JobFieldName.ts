/**
 * A job's fields, which `jobs`, `failed_jobs` and `finished_jobs` all hold.
 */
export type JobFieldName =
    | "id"
    | "queue"
    | "kind"
    | "job"
    | "payload"
    | "attempts"
    | "maxAttempts"
    | "timeoutMs"
    | "backoff"
    | "onLeaseLost"
    | "runOnce"
    | "availableAt"
    | "reservedAt"
    | "reservedUntil"
    | "reservedBy"
    | "startedAt"
    | "waitMs"
    | "lastError"
    | "createdAt";
