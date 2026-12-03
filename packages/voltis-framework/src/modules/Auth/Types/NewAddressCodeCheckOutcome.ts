/**
 * What checking a typed code for a change of address came to:
 *
 * - `matched`: it is the code of the user's waiting change, whose row
 *   is `codeId` and whose address is `emailAddress`. The row is left in
 *   place for the caller, which deletes it with the user's other codes
 *   once the address has been written.
 * - `mismatched`: it is not, and the code has tries left.
 * - `exhausted`: it is not, and that was the code's last try. The
 *   change still waits, with a code that no longer works.
 * - `no-usable-code`: the user has no code for a change of address
 *   that still works: no change waits, or its code is being sent,
 *   could not be sent, has expired or has no tries left.
 */
export type NewAddressCodeCheckOutcome =
    | { readonly outcome: "matched"; readonly codeId: string; readonly emailAddress: string }
    | { readonly outcome: "mismatched" }
    | { readonly outcome: "exhausted" }
    | { readonly outcome: "no-usable-code" };
