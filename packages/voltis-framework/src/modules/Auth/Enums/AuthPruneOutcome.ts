/**
 * What a prune of auth's expired links and codes came to, as the
 * `outcome` of its `AuthPruneReport`:
 *
 * - `Pruned`: the rows that had expired were deleted.
 * - `NotConfigured`: the app never called `Auth.configure()`, so it
 *   keeps no links or codes, and nothing was read.
 * - `TablesMissing`: a table the prune reads does not exist, so nothing
 *   could be deleted from it.
 */
export const AuthPruneOutcome = {
    Pruned: "pruned",
    NotConfigured: "not-configured",
    TablesMissing: "tables-missing",
} as const;

export type AuthPruneOutcome = typeof AuthPruneOutcome[keyof typeof AuthPruneOutcome];
