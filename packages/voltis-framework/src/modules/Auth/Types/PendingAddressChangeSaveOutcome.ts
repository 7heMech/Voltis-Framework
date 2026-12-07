/**
 * What saving a change of address the user asked for came to:
 *
 * - `saved`: the change is saved, waiting for its code, in place of
 *   any change of address the user had waiting before.
 * - `too-soon`: a code for a change of address was asked for by the
 *   user less than `auth.verification.resendAfter` ago, and nothing
 *   was saved.
 */
export type PendingAddressChangeSaveOutcome = "saved" | "too-soon";
