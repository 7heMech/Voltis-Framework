import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";

/**
 * Thrown by `Auth.createUser()`, before any SQL, when its input holds a
 * key that is not a column of the users table.
 *
 * TypeScript refuses it for a typed caller. This is what a JavaScript
 * caller, or an object spread from a request's body, meets at runtime:
 * a stray form field must never reach the database. A column that
 * exists but only the framework sets is `ReservedUserColumnError`.
 */
export class UnknownUserColumnError extends AuthError
{
    public static override readonly displayName: string = "UnknownUserColumnError";

    public override readonly code = "auth-unknown-user-column" as const;

    /**
     * The key, when it is written like a column's name. `null` for any
     * other key, which may be text a visitor sent and is never repeated.
     */
    public readonly key: string | null;

    public constructor(key: string, options?: { cause?: unknown })
    {
        const printableKey = UnknownUserColumnError.printableKeyOf(key);
        const describedKey = printableKey === null ? "a key that is not written like a column's name" : `the key '${printableKey}'`;

        super(
            `Auth.createUser() was given ${describedKey}, which is not a column of the users table. Pass the table's own ` +
                "columns and `password`, built from a validated request's fields, never a request's whole body.",
            options
        );
        this.name = "UnknownUserColumnError";
        this.key = printableKey;
    }

    private static printableKeyOf(key: string): string | null
    {
        return /^[A-Za-z_][A-Za-z0-9_]{0,62}$/u.test(key) ? key : null;
    }
}
