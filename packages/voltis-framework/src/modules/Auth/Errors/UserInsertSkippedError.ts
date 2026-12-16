import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `Auth.createUser()` when its insert stored no row and no
 * row holds the address, so the insert was skipped without an error
 * rather than refused for a taken address.
 *
 * Postgres skips a row silently only for a clash on the `email`
 * constraint the insert names, so something of the app's own on the
 * users table did it: a `BEFORE INSERT` trigger that returns `NULL`, or
 * a rule declared `DO INSTEAD NOTHING`. The message names neither the
 * address nor anything else the caller sent.
 */
export class UserInsertSkippedError extends AuthError
{
    public static override readonly displayName: string = "UserInsertSkippedError";

    public override readonly code = "auth-user-insert-skipped" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Auth.createUser() inserted no row into the users table, and no user has the address, so the insert was " +
                "skipped without an error rather than refused for a taken address. Something on the users table does " +
                "this, such as a BEFORE INSERT trigger that returns NULL or a rule declared DO INSTEAD NOTHING. Change " +
                "it to raise an error instead, or remove it.",
            options
        );
        this.name = "UserInsertSkippedError";
    }
}
