/**
 * How an identity column takes its value (`GENERATED … AS IDENTITY`).
 *
 *   Always    — the column's own sequence fills it and a supplied value
 *               is refused, so the key leaves the insert and update
 *               shapes. What `identity()` declares when no option is
 *               given.
 *   ByDefault — the sequence fills the column when an insert omits it
 *               and a supplied value wins, like `serial()`; the key is
 *               optional in an insert.
 *
 * Either form implies not-null. Recorded on the declaration; nothing
 * is emitted or checked against the database.
 */
export const IdentityGeneration = {
    Always: "always",
    ByDefault: "by default",
} as const;

export type IdentityGeneration = typeof IdentityGeneration[keyof typeof IdentityGeneration];
