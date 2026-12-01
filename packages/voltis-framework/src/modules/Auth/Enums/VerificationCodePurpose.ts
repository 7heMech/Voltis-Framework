/**
 * What a verification code proves, stored with the code so that a code
 * made for one purpose is never accepted for another:
 *
 * - `VerifyCurrentAddress`: that the user owns the address their
 *   account has.
 */
export const VerificationCodePurpose = {
    VerifyCurrentAddress: "verify-current-address",
} as const;

export type VerificationCodePurpose = typeof VerificationCodePurpose[keyof typeof VerificationCodePurpose];
