import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown when the default connection is asked for while
 * `database.default` is `null` — the explicit "this app uses no
 * database" state. `db()`, a `DB` verb, resolving `DatabaseConnection`
 * from the container, `transactional()` with no `connection` option
 * and the manager's `defaultConnectionName()` all ask for it, and so
 * does the ORM for a table with no `connection` option, which lives on
 * the default connection: a repository's read or upsert over it, for
 * one, or a `commit()` that writes what was staged for it.
 *
 * The state itself is legal (boot reports `not configured` and
 * continues); *using* the database from that state is the bug this
 * error names. Deliberately distinct from `UnknownConnectionError`:
 * asking for a named connection that does not exist is a typo; asking
 * for the default when none is declared is a configuration decision
 * the code contradicts.
 */
export class DatabaseNotConfiguredError extends DatabaseError
{
    public static override readonly displayName: string = "DatabaseNotConfiguredError";

    public override readonly code = "database-not-configured" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            `No database is configured: 'database.default' is null. Point ` +
            `'database.default' at one of the entries in 'database.connections' ` +
            `(config/database.ts) before using the default connection: db(), DB, ` +
            `an injected DatabaseConnection, or a repository, commit() or ` +
            `transactional() over a table or call with no 'connection' option.`,
            options
        );
        this.name = "DatabaseNotConfiguredError";
    }
}
