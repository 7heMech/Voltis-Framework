/**
 * What a prune of auth's expired links and codes came to:
 *
 * - `pruned`: the rows that had expired were deleted.
 * - `not-configured`: the app never called `Auth.configure()`, so it
 *   keeps no links or codes, and nothing was read.
 * - `tables-missing`: a table the prune reads does not exist, so
 *   nothing could be deleted from it. `missingTableName` names it.
 */
export type AuthPruneReport =
    | { readonly outcome: "pruned"; readonly deletedLinkCount: number; readonly deletedCodeCount: number }
    | { readonly outcome: "not-configured" }
    | { readonly outcome: "tables-missing"; readonly missingTableName: string };
