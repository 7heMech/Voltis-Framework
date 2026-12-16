import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";

/**
 * What a driver found for the hash of an ID a request presented:
 *
 * - `found`: a stored session, read whole.
 * - `none`: no row holds that hash.
 * - `unreadable`: a row holds it, but `field` is outside its domain, so
 *   the row was written by other code or edited by hand.
 */
export type SessionFindOutcome =
    | { readonly outcome: "found"; readonly record: SessionRecord }
    | { readonly outcome: "none" }
    | { readonly outcome: "unreadable"; readonly field: string };
