/**
 * What a locking select does when a row is already held: wait, refuse
 * at once (`nowait`), or leave the row out (`skip locked`). Postgres
 * refuses the last two together, which is why this is one field.
 */
export const LockWait = {
    Wait: "wait",
    NoWait: "nowait",
    SkipLocked: "skip locked",
} as const;

export type LockWait = typeof LockWait[keyof typeof LockWait];
