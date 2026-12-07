/**
 * What checking a typed verification code came to:
 *
 * - `matched`: it is the user's code, which is now used up.
 * - `mismatched`: it is not, and the code has tries left.
 * - `exhausted`: it is not, and that was the code's last try. The code
 *   no longer works, and a new one is needed.
 * - `no-usable-code`: the user has no code that still works: none was
 *   sent, it has expired, or it was sent to an address the account has
 *   since moved away from. A new one is needed.
 */
export type CodeCheckOutcome =
    | { readonly outcome: "matched" }
    | { readonly outcome: "mismatched" }
    | { readonly outcome: "exhausted" }
    | { readonly outcome: "no-usable-code" };
