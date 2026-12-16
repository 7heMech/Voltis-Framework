import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";

/**
 * One live physical connection, as the pool sees it. Implementations
 * translate every failure into the module's error taxonomy (the
 * original driver error rides in `cause`) and never reconnect — a
 * dead connection stays dead and says so.
 */
export interface DriverConnection
{
    /**
     * Extended protocol, PINNED — for every statement, zero-parameter
     * ones included: parameters bound server-side, typed rows back,
     * and exactly one statement per call. Stacked multi-statement
     * text is rejected by the server as a query-class failure, never
     * executed — the guarantee the driver-connection contract suite
     * holds both implementations to.
     */
    execute(statement: CompiledStatement): Promise<DriverQueryResult>;

    /**
     * Simple protocol: no parameters, multi-statement text allowed.
     * The escape hatch behind `unsafeRaw()` and the natural surface
     * for migration scripts.
     */
    executeRaw(sqlText: string): Promise<void>;

    /**
     * Opens a SERVER-SIDE cursor over one statement, rows pulled in
     * `batchSize` slices through the returned handle. The portal is
     * opened by an extended-protocol Parse, which the server rejects
     * for stacked text exactly as `execute()`'s extended-protocol pin
     * does — single-statement enforcement stays the SERVER's, by
     * protocol.
     *
     * One native cursor per connection, no interleaving: while a
     * cursor is open the connection runs nothing else — a plain
     * statement issued alongside it does not settle until the cursor
     * closes, and a second cursor queued behind an open one never
     * becomes usable. Callers own that discipline; the driver does
     * not police it.
     *
     * Failure semantics: a query-class failure surfaces from the
     * cursor's `read()` and leaves the connection usable; a
     * connection-class failure marks the connection dead. Either
     * way the cursor's `close()` is a settled no-op from then on —
     * a native close waits on a ready signal that a terminated
     * backend never sends and an errored cursor may never see, so
     * implementations MUST skip it once the connection is unusable
     * or a read has failed.
     */
    openCursor(statement: CompiledStatement, batchSize: number): Promise<DriverCursor>;

    /** A cheap liveness round-trip — the pool's validation probe. */
    ping(): Promise<void>;

    /**
     * Death notification: fires at most once, when the underlying
     * socket/session fails outside a query. After it fires the
     * connection is permanently unusable — the driver MUST NOT
     * reconnect; healing is the pool's job alone. A listener
     * registered after death has already been announced is invoked
     * immediately, so no observer can miss it. Listeners must not
     * throw.
     */
    onDeath(notifyDeath: (error: DatabaseError) => void): void;

    /**
     * Whether the link is TLS-encrypted — feeds boot-check visibility
     * (production boots flag unencrypted database links).
     */
    isEncrypted(): boolean;

    /**
     * Wipe the session's accumulated state — temp tables, session
     * `SET`s, prepared statements, `LISTEN` registrations, session
     * advisory locks — and re-apply any post-connect establishment
     * (a configured `search_path`), leaving the session as freshly
     * established. The pool's release hygiene calls this on dirtied
     * connections before they re-enter circulation; a rejection means
     * the connection must be evicted, never reused. Implementations
     * MUST bound the round trip (the Postgres adapter carries a
     * per-query read timeout): the pool awaits this on the releasing
     * caller's stack, so a wedged socket has to surface as a
     * rejection, never an unbounded wait.
     */
    resetSession(): Promise<void>;

    /**
     * Deliberate teardown. Safe on an already-dead connection, and
     * idempotent. Implementations MUST bound it as they bound
     * `resetSession()`: the pool awaits close on the reaper's sweep and
     * on the drain's idle pass, so a graceful close stalled on a
     * half-open socket has to be forced past a deadline and REJECT to
     * say so — the connection is closed either way; the rejection is
     * what reaches the pool's maintenance channel.
     */
    close(): Promise<void>;
}
