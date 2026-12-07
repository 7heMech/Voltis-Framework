/**
 * What a row of the verification codes table is for, stored with it so
 * that a code made for one purpose is never accepted for another:
 *
 * - `VerifyCurrentAddress`: its code proves that the user owns the
 *   address their account has.
 * - `ProveNewAddress`: its code proves that the user owns the address
 *   they asked to change to, which the row holds. The row is the
 *   change that waits to be confirmed, and outlives its code.
 * - `CancelledAddressChange`: what is left of a change of address the
 *   user cancelled. It holds no address and no code, and is kept only
 *   so that it counts towards the wait for the next code
 *   (`auth.verification.resendAfter`): cancelling a change and asking
 *   for another does not get a code sent any sooner.
 */
export const VerificationCodePurpose = {
    VerifyCurrentAddress: "verify-current-address",
    ProveNewAddress: "prove-new-address",
    CancelledAddressChange: "cancelled-address-change",
} as const;

export type VerificationCodePurpose = typeof VerificationCodePurpose[keyof typeof VerificationCodePurpose];
