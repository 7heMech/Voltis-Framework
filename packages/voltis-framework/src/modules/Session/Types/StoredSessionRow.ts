/**
 * A session row as the driver's SELECT hands it back, before any field is
 * judged: a row comes from outside the process. Times arrive as epoch
 * milliseconds in text, or `null` when the stored time is not finite, so a
 * time no `Instant` can hold reaches the reader instead of failing the
 * read.
 */
export type StoredSessionRow = {
    readonly id: unknown;
    readonly tokenHash: unknown;
    readonly userId: unknown;
    readonly payload: unknown;
    readonly ipAddress: unknown;
    readonly userAgent: unknown;
    readonly createdAtMs: unknown;
    readonly lastActivityAtMs: unknown;
    readonly expiresAtMs: unknown;
};
