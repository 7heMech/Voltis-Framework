import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { StoredUserRow } from "@voltis/modules/Auth/Types/StoredUserRow";

/**
 * Makes the copy of a users row that the framework hands out as a
 * user: `context.user`, and every user `Auth` answers with. The copy
 * leaves out the password hash and the sessions-invalidated stamp, and
 * cannot be changed, so no code that is handed a user can alter what
 * the rest of the request sees.
 *
 * The copy's own object, and every array and plain object inside it,
 * such as a `jsonb` column's document, is frozen at every depth. A
 * value of another kind, such as an `Instant` or a byte array, is
 * handed on as it is: a byte array cannot be frozen.
 */
export class UserSnapshot
{
    public static readonly displayName: string = "UserSnapshot";

    /** The columns of a users row that never leave the Auth module. */
    private static readonly WITHHELD_COLUMNS: ReadonlySet<string> = new Set(["passwordHash", "sessionsInvalidatedStamp"]);

    /**
     * The user a stored row is handed out as. `AuthUser` is the type
     * the app's own declaration gives a user, which the framework's
     * code cannot see, so this is the one place a row is given it.
     */
    public static of(storedRow: StoredUserRow): AuthUser
    {
        const snapshot: Record<string, unknown> = {};

        for (const [columnName, cell] of Object.entries(storedRow))
        {
            if (UserSnapshot.WITHHELD_COLUMNS.has(columnName) === false)
            {
                Object.defineProperty(snapshot, columnName, {
                    value: UserSnapshot.frozenCopyOf(cell),
                    enumerable: true,
                });
            }
        }

        return Object.freeze(snapshot) as unknown as AuthUser;
    }

    private static frozenCopyOf(cell: unknown): unknown
    {
        if (Array.isArray(cell))
        {
            return Object.freeze(cell.map((element: unknown) => UserSnapshot.frozenCopyOf(element)));
        }

        if (UserSnapshot.isPlainObject(cell))
        {
            const copy: Record<string, unknown> = {};

            for (const [key, value] of Object.entries(cell))
            {
                // Defined, not assigned: assigning a key named
                // `__proto__` would set the copy's prototype.
                Object.defineProperty(copy, key, { value: UserSnapshot.frozenCopyOf(value), enumerable: true });
            }

            return Object.freeze(copy);
        }

        return cell;
    }

    private static isPlainObject(value: unknown): value is Readonly<Record<string, unknown>>
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
