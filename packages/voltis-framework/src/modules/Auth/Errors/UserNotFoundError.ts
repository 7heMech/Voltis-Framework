import { RecordNotFoundError } from "@voltis/modules/Database/Errors/RecordNotFoundError";

/**
 * Thrown by `Auth.findUserOrFail()`, and by a call that was handed a
 * user who is no longer there, such as
 * `context.auth.establishSession()` for a user deleted meanwhile. A
 * retired user is not found either.
 *
 * It extends the Database module's `RecordNotFoundError`, so the
 * default handler answers it with a `404` and the generic body an
 * unmatched route gets, and a userland mapping of that class covers it.
 * It names the statement and never the id it looked for.
 */
export class UserNotFoundError extends RecordNotFoundError
{
    public static override readonly displayName: string = "UserNotFoundError";

    public constructor(sql: string, options?: { cause?: unknown })
    {
        super(sql, options);
        this.name = "UserNotFoundError";

        // The inherited message advises the query builder's first(); a
        // caller of Auth needs the verbs of the call it made.
        this.message = `No user matched — statement: ${sql}. Use Auth.findUser(), which answers null, for a lookup that ` +
            "may match nobody.";
    }
}
