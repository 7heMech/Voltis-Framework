import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import type { ColumnCipher } from "#voltis/modules/Database/Query/Execution/ColumnCipher";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { DriverCursorBatch } from "#voltis/modules/Database/Types/DriverCursorBatch";
import type { OpenStream } from "#voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { StreamConnectionLease } from "#voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";
import type { StreamReleaseOutcome } from "#voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import type { StreamSlot } from "#voltis/modules/Database/Transactions/StreamSlot";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";

/**
 * A stream's lease inside a transaction: the cursor runs on the
 * session's one connection, and the open and EVERY read go through
 * the session queue, so the one-statement-at-a-time invariant holds
 * and a read in flight always completes before anything enqueued
 * after it. The slot is claimed at the first pull — a stream created
 * and never iterated holds nothing — and while it is held the session
 * refuses every other statement with `TransactionStreamOpenError`.
 * No pool release and no leak-net registration here: the connection
 * is the transaction's, and settlement is the net.
 */
export class SessionStreamLease implements StreamConnectionLease
{
    private slot: StreamSlot | null = null;

    public constructor(
        private readonly session: TransactionSession,
        private readonly statement: CompiledStatement,
        private readonly batchSize: number,
        private readonly cipher: ColumnCipher
    )
    {
    }

    public async acquire(stream: OpenStream): Promise<DriverCursor>
    {
        // A first pull beside the unit of work's flush waits for it, as
        // a statement does; any other claims the slot in the same step.
        if (this.session.flushScopeBlocksCaller())
        {
            await this.session.waitWhileFlushScopeBlocksCaller();
        }

        const slot = this.session.claimStreamSlot({
            sql: this.statement.text,
            parameterCount: this.statement.parameters.length,
        });

        this.slot = slot;
        slot.bindStream(stream);

        let cursor: DriverCursor;

        try
        {
            cursor = await this.session.enqueueStreamWork(
                async () => this.session.pooledConnection.driverConnection.openCursor(
                    this.session.annotator.annotate(await this.cipher.encryptMarkedBinds(this.statement)),
                    this.batchSize
                ),
                { allowAborted: false }
            );
        }
        catch (openFailure)
        {
            this.slot = null;
            this.session.releaseStreamSlot(slot);
            throw openFailure;
        }

        slot.bindCursor(cursor);

        return new QueuedDriverCursor(this.session, cursor);
    }

    public async release(_outcome: StreamReleaseOutcome, failure: unknown): Promise<void>
    {
        const slot = this.slot;

        if (slot === null)
        {
            return;
        }

        this.slot = null;

        try
        {
            // Settlement or a savepoint exit already closed the cursor;
            // a lost connection has nothing left to close.
            const skipsClose = slot.wasClosedByControl
                || failure instanceof ConnectionLostError
                || this.session.hasConnectionClassAbort;

            if (skipsClose === false && slot.cursor !== null)
            {
                const cursor = slot.cursor;

                await this.session.enqueueStreamWork(() => cursor.close(), { allowAborted: true });
            }
        }
        finally
        {
            this.session.releaseStreamSlot(slot);
        }
    }
}

/** The cursor as the stream sees it inside a transaction: every read is a unit on the session queue. */
class QueuedDriverCursor implements DriverCursor
{
    public constructor(
        private readonly session: TransactionSession,
        private readonly cursor: DriverCursor
    )
    {
    }

    public async read(): Promise<DriverCursorBatch>
    {
        return await this.session.enqueueStreamWork(() => this.cursor.read(), { allowAborted: false });
    }

    public async close(): Promise<void>
    {
        await this.session.enqueueStreamWork(() => this.cursor.close(), { allowAborted: true });
    }
}
