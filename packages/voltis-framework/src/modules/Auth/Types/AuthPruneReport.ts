import type { AuthPruneOutcome } from "@voltis/modules/Auth/Enums/AuthPruneOutcome";

/**
 * What a prune of auth's expired links and codes came to: its outcome,
 * with how many links and codes were deleted when it pruned, and the
 * table that does not exist when one was missing.
 */
export type AuthPruneReport =
    | { readonly outcome: typeof AuthPruneOutcome.Pruned; readonly deletedLinkCount: number; readonly deletedCodeCount: number }
    | { readonly outcome: typeof AuthPruneOutcome.NotConfigured }
    | { readonly outcome: typeof AuthPruneOutcome.TablesMissing; readonly missingTableName: string };
