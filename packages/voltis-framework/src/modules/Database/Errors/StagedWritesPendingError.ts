import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * `clear()` was called while writes are staged. `clear()` lets a batch
 * loop's objects go between its commits, and the staged set holds each
 * staged write's object until a commit writes it, so clearing then
 * would let none of them go: the loop has not committed its batch.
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
            `not been committed, and the staged set holds the objects they belong to until a commit writes them, so ` +
            `clearing would let none of them go. Call commit() or discard() first.`,
            options
        );
        this.name = "StagedWritesPendingError";
        this.stagedWriteCount = stagedWriteCount;
    }
}
