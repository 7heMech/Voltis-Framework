import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown when `db()`, `DB`, or an injected `DatabaseConnection` is
 * used while `database.default` is `null` — the explicit "this app
 * uses no database" state.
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
            `(config/database.ts) before using db(), DB, or an injected ` +
            `DatabaseConnection.`,
            options
        );
        this.name = "DatabaseNotConfiguredError";
    }
}
