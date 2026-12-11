import { InvalidNewUserError } from "#voltis/modules/Auth/Errors/InvalidNewUserError";
import { ReservedUserColumnError } from "#voltis/modules/Auth/Errors/ReservedUserColumnError";
import { UnknownUserColumnError } from "#voltis/modules/Auth/Errors/UnknownUserColumnError";
import { EmailAddressRule } from "#voltis/modules/Auth/Internal/EmailAddressRule";
import type { NewUserValues } from "#voltis/modules/Auth/Types/NewUserValues";
import type { ReservedUserColumn } from "#voltis/modules/Auth/Types/ReservedUserColumn";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";

/**
 * Judges what `Auth.createUser()` was given, before any SQL. The types
 * already refuse a wrong key or value for a typed caller. This is the
 * same refusal at runtime, since an object spread from a request's body
 * can carry anything:
 *
 * - **The framework's own columns never come from input.** `id`,
 *   `passwordHash`, `emailVerifiedAt` and `sessionsInvalidatedStamp`
 *   are refused, so no request sets its own id, hash, verified state or
 *   sessions-invalidated stamp.
 * - **A key that is not a column of the users table is refused,** so a
 *   stray form field never reaches the database.
 * - **Only the object's own keys are read.**
 *
 * A column of the app's own, such as `isAdmin`, is a real column, so it
 * is taken: an app passes a validated request's fields, never a
 * request's whole body.
 */
export class NewUserInputReader
{
    public static readonly displayName: string = "NewUserInputReader";

    /** The columns only the framework sets. */
    private static readonly RESERVED_COLUMNS: ReadonlySet<ReservedUserColumn> = new Set<ReservedUserColumn>([
        "id",
        "passwordHash",
        "emailVerifiedAt",
        "sessionsInvalidatedStamp",
    ]);

    public static read(input: unknown, usersTable: TableDefinition): NewUserValues
    {
        if (typeof input !== "object" || input === null || Array.isArray(input))
        {
            throw new InvalidNewUserError("input", "it takes one object holding the new user's values.");
        }

        const ownColumnValues: Record<string, unknown> = {};

        for (const key of Object.keys(input))
        {
            if (key === "email" || key === "password")
            {
                continue;
            }

            if (NewUserInputReader.isReservedColumn(key))
            {
                throw new ReservedUserColumnError(key);
            }

            if (usersTable.hasColumn(key) === false)
            {
                throw new UnknownUserColumnError(key);
            }

            ownColumnValues[key] = Reflect.get(input, key);
        }

        return {
            emailAddress: NewUserInputReader.readEmailAddress(input),
            password: NewUserInputReader.readPassword(input),
            ownColumnValues: ownColumnValues,
        };
    }

    private static isReservedColumn(key: string): key is ReservedUserColumn
    {
        return (NewUserInputReader.RESERVED_COLUMNS as ReadonlySet<string>).has(key);
    }

    private static readEmailAddress(input: object): string
    {
        const emailAddress = Object.hasOwn(input, "email") ? EmailAddressRule.normalise(Reflect.get(input, "email")) : null;

        if (emailAddress === null)
        {
            throw new InvalidNewUserError(
                "email",
                "`email` must be an email address: ASCII text of at most 254 bytes that a mail server accepts."
            );
        }

        return emailAddress;
    }

    /**
     * The password, or `null` when none was given. A password is kept
     * exactly as given, every space included. One that is not
     * well-formed text is refused: a lone surrogate has no UTF-8 form,
     * so every such password would be hashed as the same bytes.
     */
    private static readPassword(input: object): string | null
    {
        const password: unknown = Object.hasOwn(input, "password") ? Reflect.get(input, "password") : undefined;

        if (password === undefined)
        {
            return null;
        }

        if (typeof password !== "string" || password === "" || password.isWellFormed() === false)
        {
            throw new InvalidNewUserError(
                "password",
                "`password` must be well-formed text that is not empty, or be left out for an account with no password."
            );
        }

        return password;
    }
}
