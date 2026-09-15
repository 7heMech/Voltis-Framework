/**
 * When a deferrable constraint is checked (`DEFERRABLE INITIALLY …`).
 *
 *   InitiallyImmediate — at the end of each statement, unless the
 *                        transaction defers it with `SET CONSTRAINTS`.
 *   InitiallyDeferred  — at commit, so one transaction may insert a
 *                        pair of mutually referencing rows in either
 *                        order.
 *
 * An omitted option declares the constraint `NOT DEFERRABLE`, the
 * server default. Recorded on the declaration; nothing is emitted or
 * checked against the database.
 */
export const ConstraintDeferrability = {
    InitiallyImmediate: "initially immediate",
    InitiallyDeferred: "initially deferred",
} as const;

export type ConstraintDeferrability = typeof ConstraintDeferrability[keyof typeof ConstraintDeferrability];
