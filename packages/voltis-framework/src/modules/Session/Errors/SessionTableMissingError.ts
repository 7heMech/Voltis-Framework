import { SessionError } from "@voltis/modules/Session/Errors/SessionError";

/**
 * Thrown when the session's table does not exist: on the first statement
 * that needs it, or when the install's own check finds none where one is
 * required.
 */
export class SessionTableMissingError extends SessionError
{
    public static override readonly displayName: string = "SessionTableMissingError";

    public override readonly code = "session-table-missing" as const;

    public readonly tableName: string;

    public constructor(tableName: string, options?: { cause?: unknown })
    {
        super(
            `The session table '${tableName}' does not exist. Create it with 'bun voltis session:install-table', ` +
            "or set session.enabled to false if this app keeps no sessions.",
            options
        );
        this.name = "SessionTableMissingError";
        this.tableName = tableName;
    }
}
