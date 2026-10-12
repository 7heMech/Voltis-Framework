import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * `clear()` was called while writes are staged. Clearing drops the
 * objects this request tracks, which would leave the staged writes
 * pointing at objects the unit of work no longer knows.
 */
export class StagedWritesPendingError extends DatabaseError
{
    public static override readonly displayName: string = "StagedWritesPendingError";

    public override readonly code = "database-staged-writes-pending" as const;
    public readonly stagedWriteCount: number;

    public constructor(stagedWriteCount: number, options?: { cause?: unknown })
    {
        super(
            `clear() was refused: ${stagedWriteCount} staged ${stagedWriteCount === 1 ? "write has" : "writes have"} ` +
            `not been committed, and clearing would drop the objects they belong to. Call commit() or discard() ` +
            `first.`,
            options
        );
        this.name = "StagedWritesPendingError";
        this.stagedWriteCount = stagedWriteCount;
    }
}
