import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";
import type { ReservedUserColumn } from "@voltis/modules/Auth/Types/ReservedUserColumn";

/**
 * Thrown by `Auth.createUser()`, before any SQL, when its input holds a
 * column only the framework sets: `id`, `passwordHash`,
 * `emailVerifiedAt` or `sessionsInvalidatedStamp`.
 *
 * TypeScript refuses these for a typed caller. This is what a
 * JavaScript caller, or an object spread from a request's body, meets
 * at runtime: no request can set its own id, hash or verified state.
 */
export class ReservedUserColumnError extends AuthError
{
    public static override readonly displayName: string = "ReservedUserColumnError";

    public override readonly code = "auth-reserved-user-column" as const;

    /** The column the input tried to set. */
    public readonly columnName: ReservedUserColumn;

    public constructor(columnName: ReservedUserColumn, options?: { cause?: unknown })
    {
        super(
            `Auth.createUser() was given '${columnName}', a column only the framework sets. ` +
                ReservedUserColumnError.adviceFor(columnName),
            options
        );
        this.name = "ReservedUserColumnError";
        this.columnName = columnName;
    }

    /** What to pass in the column's place, or that it is left out. */
    private static adviceFor(columnName: ReservedUserColumn): string
    {
        switch (columnName)
        {
            case "passwordHash":
                return "Pass the plain password as `password`, which createUser() hashes.";
            case "emailVerifiedAt":
                return "To mark the address verified, pass `{ emailVerified: true }` as the second argument.";
            case "id":
            case "sessionsInvalidatedStamp":
                return "Leave it out: it is filled in when the user is made.";
            default:
                return ReservedUserColumnError.unknownColumn(columnName);
        }
    }

    private static unknownColumn(columnName: never): never
    {
        throw new Error(`unknown reserved user column '${String(columnName)}'`);
    }
}
