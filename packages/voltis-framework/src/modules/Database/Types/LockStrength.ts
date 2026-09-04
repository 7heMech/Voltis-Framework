/**
 * The four row-lock strengths Postgres offers a locking select, in the
 * server's own vocabulary — the `FOR …` clause's spelling
 * (`FOR UPDATE`, `FOR NO KEY UPDATE`, `FOR SHARE`, `FOR KEY SHARE`).
 * Chosen through the builder's `lockForUpdate()` family; carrying the
 * clause's own words lets `LockOutsideTransactionError` name the
 * strength exactly as the statement would have.
 */
export const LockStrength = {
    Update: "update",
    NoKeyUpdate: "no key update",
    Share: "share",
    KeyShare: "key share",
} as const;

export type LockStrength = typeof LockStrength[keyof typeof LockStrength];
