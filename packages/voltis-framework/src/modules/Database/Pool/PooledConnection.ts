import { PooledConnectionState } from "@voltis/modules/Database/Types/PooledConnectionState";
import type { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";

/**
 * One pooled physical connection: the driver connection plus the
 * bookkeeping the pool's policies read — lifecycle state, monotonic
 * age/idle clocks, a use counter, and the death subscription. The
 * wrapper marks itself DEAD the instant the driver announces death,
 * so every pool decision point (acquire, release, sweep) sees the
 * truth without polling.
 *
 * Time is MONOTONIC milliseconds throughout (`performance.now()`
 * domain, injected by the pool) — ages and idle spans must never
 * jump with wall-clock adjustments.
 *
 * The wrapper records state; the POOL owns every transition decision
 * and is the single writer.
 */
export class PooledConnection
{
    private currentState: PooledConnectionState = PooledConnectionState.Idle;
    private sessionDirty = false;
    private idleSinceMonotonicMs: number;
    private handedOutCount = 0;
    private announcedDeathError: DatabaseError | null = null;
    private driverAnnouncedDeath = false;

    public constructor(
        public readonly driverConnection: DriverConnection,
        public readonly createdAtMonotonicMs: number
    )
    {
        this.idleSinceMonotonicMs = createdAtMonotonicMs;

        this.driverConnection.onDeath((deathError) =>
        {
            this.driverAnnouncedDeath = true;
            this.markDead(deathError);
        });
    }

    public get state(): PooledConnectionState
    {
        return this.currentState;
    }

    /** How many times the pool has handed this connection to a caller. */
    public get useCount(): number
    {
        return this.handedOutCount;
    }

    /**
     * The error the connection was marked dead with — the death the
     * driver announced, or the failure the framework evicted it for;
     * `null` while it lives.
     */
    public get deathError(): DatabaseError | null
    {
        return this.announcedDeathError;
    }

    /**
     * True once the driver announced this connection's death: its
     * socket or session failed outside a query, so nothing sent on it
     * can reach the server. A dead state alone does not say that — the
     * framework also marks a connection dead to force its eviction
     * when a failure leaves its session in doubt, and that socket may
     * still work.
     */
    public get hasDriverAnnouncedDeath(): boolean
    {
        return this.driverAnnouncedDeath;
    }

    public ageSeconds(nowMonotonicMs: number): number
    {
        return (nowMonotonicMs - this.createdAtMonotonicMs) / 1_000;
    }

    /**
     * Seconds since the last release — or since creation while the
     * connection has never been handed out.
     */
    public idleSeconds(nowMonotonicMs: number): number
    {
        return (nowMonotonicMs - this.idleSinceMonotonicMs) / 1_000;
    }

    public markInUse(): void
    {
        this.currentState = PooledConnectionState.InUse;
        this.handedOutCount += 1;
    }

    public markIdle(nowMonotonicMs: number): void
    {
        this.currentState = PooledConnectionState.Idle;
        this.idleSinceMonotonicMs = nowMonotonicMs;
    }

    public markRetiring(): void
    {
        this.currentState = PooledConnectionState.Retiring;
    }

    public markDead(error: DatabaseError): void
    {
        // A death announcement can race a deliberate close; the closed
        // record wins — the connection was already down on purpose.
        if (this.currentState === PooledConnectionState.Closed)
        {
            return;
        }

        this.currentState = PooledConnectionState.Dead;
        this.announcedDeathError = error;
    }

    /**
     * The session carries state that outlives statements — a
     * non-`LOCAL` `SET`, a temp table, an `unsafeRaw` script's
     * arbitrary effects. The execution paths record it here; the
     * pool's release hygiene reads it to know which connections need
     * a `resetSession()` before re-entering circulation.
     */
    public markSessionDirty(): void
    {
        this.sessionDirty = true;
    }

    public get isSessionDirty(): boolean
    {
        return this.sessionDirty;
    }

    /** Recorded by the pool after a successful `resetSession()`. */
    public clearSessionDirty(): void
    {
        this.sessionDirty = false;
    }

    public markClosed(): void
    {
        this.currentState = PooledConnectionState.Closed;
    }
}
