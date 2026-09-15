/**
 * What a foreign key does when the row it references is deleted or
 * has its key updated (`ON DELETE …` / `ON UPDATE …`) — the Postgres
 * set.
 *
 *   Cascade    — the referencing rows are deleted, or their key
 *                columns updated, along with the referenced row.
 *   Restrict   — the delete or update is refused, checked at once and
 *                never deferred.
 *   SetNull    — the referencing columns become null.
 *   SetDefault — the referencing columns take their declared default.
 *   NoAction   — the delete or update is refused unless the referencing
 *                rows are gone by the time the check runs: at statement
 *                end, or at commit when the constraint is deferred. The
 *                server default, which an omitted option also means.
 *
 * Recorded on the declaration; nothing is emitted or checked against
 * the database.
 */
export const ForeignKeyAction = {
    Cascade: "cascade",
    Restrict: "restrict",
    SetNull: "set null",
    SetDefault: "set default",
    NoAction: "no action",
} as const;

export type ForeignKeyAction = typeof ForeignKeyAction[keyof typeof ForeignKeyAction];
