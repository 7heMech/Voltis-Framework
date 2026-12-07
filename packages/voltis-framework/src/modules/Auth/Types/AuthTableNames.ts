/**
 * The names of the three tables the Auth module keeps its links and
 * codes in, as `config/auth.ts` gives them. The users table is not
 * among them: its name is its declaration's.
 */
export type AuthTableNames = {
    /** The table of reset links and first-password links. */
    readonly resetTokens: string;

    /** The table of magic sign-in links. */
    readonly magicLinks: string;

    /** The table of email verification codes. */
    readonly verificationCodes: string;
};
