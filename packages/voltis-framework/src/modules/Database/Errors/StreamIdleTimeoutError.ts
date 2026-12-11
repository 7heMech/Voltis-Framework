import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * A pull on a stream the idle watchdog already closed: a window
 * (`stream({ idleTimeoutMs })`, defaulting from
 * `database.streaming.idleTimeoutMs`) passed with no pull, so the
 * cursor was closed and its connection released. Off unless the app
 * turns it on — cutting off a consumer that legitimately pauses is
 * the operator's decision.
 *
 * Redaction: the statement text and the parameter COUNT, never
 * parameter values.
 */
export class StreamIdleTimeoutError extends DatabaseError
{
    public static override readonly displayName: string = "StreamIdleTimeoutError";

    public override readonly code = "database-stream-idle-timeout" as const;
    public readonly idleTimeoutMs: number;
    public readonly sql: string;
    public readonly parameterCount: number;

    public constructor(
        idleTimeoutMs: number,
        statement: { readonly sql: string; readonly parameterCount: number },
        options?: { cause?: unknown }
    )
    {
        super(
            `The stream was closed by the idle watchdog after ${idleTimeoutMs}ms with no pull, and its connection ` +
            `released — statement: ${statement.sql} — parameters: ${statement.parameterCount} (values withheld by ` +
            `Voltis). A consumer that legitimately pauses this long should raise idleTimeoutMs, or use chunk() to ` +
            `hold nothing between batches.`,
            options
        );
        this.name = "StreamIdleTimeoutError";
        this.idleTimeoutMs = idleTimeoutMs;
        this.sql = statement.sql;
        this.parameterCount = statement.parameterCount;
    }
}
