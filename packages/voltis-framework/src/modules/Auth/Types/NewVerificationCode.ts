/**
 * A verification code that has just been made, with the hash it is
 * stored as. The code itself goes into the email and is kept nowhere
 * else.
 */
export type NewVerificationCode = {
    /** The code's eight characters, with no separator. */
    readonly code: string;

    readonly codeHash: string;
};
