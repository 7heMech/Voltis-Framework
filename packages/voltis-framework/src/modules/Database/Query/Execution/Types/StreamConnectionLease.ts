import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { OpenStream } from "#voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { StreamReleaseOutcome } from "#voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";

/**
 * How a stream holds its one physical connection — the difference
 * between a stream outside a transaction (a pooled connection,
 * acquired at the first pull and returned when the stream ends) and
 * one inside a transaction (the session's own connection, its cursor
 * work serialised on the session queue). `ResultStream` is one code
 * path over either.
 */
export interface StreamConnectionLease
{
    /**
     * The first pull: acquire the connection, open the cursor, and
     * register the stream with the leak net when a live request scope
     * exists. A failure releases whatever was acquired before it
     * rejects — the caller holds nothing.
     */
    acquire(stream: OpenStream): Promise<DriverCursor>;

    /**
     * The end of the stream, however it ended. `failure` is the read
     * or open failure that ended it, `null` otherwise; the lease judges
     * the connection's health from it and from the connection itself,
     * never from the error's class alone, and returns a healthy
     * connection or releases a corpse for eviction. Idempotent.
     */
    release(outcome: StreamReleaseOutcome, failure: unknown): Promise<void>;
}
