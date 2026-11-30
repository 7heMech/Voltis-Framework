/**
 * The base for the Auth module's errors: something the sign-in system
 * could not do because of how the app is set up or how a call was made,
 * such as a config value it cannot use, a users table that lacks a
 * column, or a call made inside a database transaction. They extend
 * `Error`, not an exception family: each is a mechanism failure, not a
 * business rule.
 *
 * What a visitor did wrong, such as a wrong password or an address that
 * is taken, is not one of these: those are the exceptions in
 * `Auth/Exceptions/`, which the HTTP layer answers as a failed
 * validation or a refusal.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a
 * stable machine-readable identifier. Catch the whole family with
 * `{ exceptions: [AuthError], handler }`.
 */
export abstract class AuthError extends Error
{
    public static readonly displayName: string = "AuthError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "AuthError";
    }
}
