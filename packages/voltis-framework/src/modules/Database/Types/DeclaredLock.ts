import type { LockStrength } from "#voltis/modules/Database/Types/LockStrength";

/**
 * A row-lock clause a builder declared inside a statement — at the top
 * level, or nested in a CTE, a subquery source or a subquery
 * expression. The grammar records it the moment it writes the clause,
 * the compilers carry it onto the `CompiledStatement`, and the
 * connection that runs the statement consults it: outside a
 * transaction such a lock is released at statement end and protects
 * nothing, so the statement is refused before any socket is touched.
 * Only ever derived from a builder's statement tree — a hand-written
 * `for update` in raw or template text is never sniffed and stays the
 * author's responsibility.
 */
export type DeclaredLock = {
    readonly strength: LockStrength;
};
