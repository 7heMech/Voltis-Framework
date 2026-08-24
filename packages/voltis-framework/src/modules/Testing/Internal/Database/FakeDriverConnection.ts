import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";

export type FakeDriverConnectionOptions = {
    /** Rendered into rejection messages; defaults to a fake redacted form. */
    readonly targetDescription?: string;

    /** What `isEncrypted()` reports. Defaults to `false` (plaintext). */
    readonly encrypted?: boolean;

    /**
     * Artificial settle delay applied to `execute()` and
     * `executeRaw()` after the dead/closed guards — the lever
     * slow-query tests use to make a fake statement measurably slow.
     */
    readonly executeLatencyMs?: number;
};

type ScriptedOutcome =
    | { readonly kind: "result"; readonly result: DriverQueryResult }
    | { readonly kind: "failure"; readonly error: Error };

type ScriptedRule = {
    readonly textFragment: string;
    readonly outcome: ScriptedOutcome;
};

/**
 * A scripted, in-memory `DriverConnection` — the driver-free seam the
 * fast suites run on. Statements are matched by text fragment against
 * scripted results or failures (first match wins, in scripting
 * order), with a configurable default for everything unscripted.
 *
 * Lifecycle semantics deliberately mirror the real adapter, because
 * the driver-connection contract suite runs the SAME cases over both:
 * death announces at most once and late listeners hear it
 * immediately; a dead or deliberately closed connection rejects all
 * work with `ConnectionLostError` and never reconnects; `close()` is
 * settle-safe on any state and never announces a death.
 *
 * Recording is ATTEMPT-based: `executedStatements`, `executedRawTexts`
 * and `pingCount` grow on every call, including calls that reject for
 * a dead or closed state — so tests can assert both what ran and what
 * was wrongly attempted.
 */
export class FakeDriverConnection implements DriverConnection
{
    private readonly targetDescription: string;
    private readonly encrypted: boolean;
    private readonly executeLatencyMs: number;

    private readonly scriptedRules: ScriptedRule[] = [];
    private defaultResult: DriverQueryResult = { rows: [], affectedCount: null };
    private pingFailure: Error | null = null;
    private closeFailure: Error | null = null;

    private readonly statementLog: CompiledStatement[] = [];
    private readonly rawTextLog: string[] = [];
    private pingAttempts = 0;
    private closeCalls = 0;

    private readonly deathListeners: Array<(error: DatabaseError) => void> = [];
    private announcedDeath: DatabaseError | null = null;
    private isClosedDeliberately = false;

    public constructor(options: FakeDriverConnectionOptions = {})
    {
        this.targetDescription = options.targetDescription ?? "postgres://fake:***@fake-host:5432/fake_database";
        this.encrypted = options.encrypted ?? false;
        this.executeLatencyMs = options.executeLatencyMs ?? 0;
    }

    /** Every `execute()` attempt, in call order — rejected attempts included. */
    public get executedStatements(): readonly CompiledStatement[]
    {
        return this.statementLog;
    }

    /** Every `executeRaw()` attempt, in call order — rejected attempts included. */
    public get executedRawTexts(): readonly string[]
    {
        return this.rawTextLog;
    }

    public get pingCount(): number
    {
        return this.pingAttempts;
    }

    public get closeCount(): number
    {
        return this.closeCalls;
    }

    /** The announced death, `null` while the connection is alive. */
    public get announcedDeathError(): DatabaseError | null
    {
        return this.announcedDeath;
    }

    /** Script a result for every statement whose text contains the fragment. */
    public scriptResultFor(textFragment: string, result: DriverQueryResult): this
    {
        this.scriptedRules.push({ textFragment, outcome: { kind: "result", result } });

        return this;
    }

    /** Script a rejection for every statement whose text contains the fragment. */
    public scriptFailureFor(textFragment: string, error: Error): this
    {
        this.scriptedRules.push({ textFragment, outcome: { kind: "failure", error } });

        return this;
    }

    /** The result every unscripted statement resolves with. */
    public scriptDefaultResult(result: DriverQueryResult): this
    {
        this.defaultResult = result;

        return this;
    }

    /** Make every later `ping()` reject with this error; `null` restores success. */
    public scriptPingFailure(error: Error | null): this
    {
        this.pingFailure = error;

        return this;
    }

    /**
     * Make every later `close()` reject with this error; `null`
     * restores success. A failed close still counts the attempt but
     * does NOT mark the connection closed — the teardown failed, so
     * the state honestly did not change.
     */
    public scriptCloseFailure(error: Error | null): this
    {
        this.closeFailure = error;

        return this;
    }

    /**
     * Announce the death of this connection — the fake's stand-in for
     * a killed backend or dropped socket. At most one announcement
     * ever happens; later calls are ignored.
     */
    public simulateDeath(error?: DatabaseError): void
    {
        if (this.announcedDeath !== null)
        {
            return;
        }

        this.announcedDeath = error
            ?? new ConnectionLostError(this.targetDescription, "the fake connection was killed");

        for (const notifyDeath of this.deathListeners)
        {
            notifyDeath(this.announcedDeath);
        }

        this.deathListeners.length = 0;
    }

    public async execute(statement: CompiledStatement): Promise<DriverQueryResult>
    {
        this.statementLog.push(statement);
        this.rejectWhenUnusable();
        await this.applyExecuteLatency();

        const matchedRule = this.scriptedRules.find((rule) => statement.text.includes(rule.textFragment));

        if (matchedRule === undefined)
        {
            return this.defaultResult;
        }

        if (matchedRule.outcome.kind === "failure")
        {
            throw matchedRule.outcome.error;
        }

        return matchedRule.outcome.result;
    }

    public async executeRaw(sqlText: string): Promise<void>
    {
        this.rawTextLog.push(sqlText);
        this.rejectWhenUnusable();
        await this.applyExecuteLatency();

        const matchedRule = this.scriptedRules.find((rule) => sqlText.includes(rule.textFragment));

        if (matchedRule !== undefined && matchedRule.outcome.kind === "failure")
        {
            throw matchedRule.outcome.error;
        }
    }

    public async ping(): Promise<void>
    {
        this.pingAttempts += 1;
        this.rejectWhenUnusable();

        if (this.pingFailure !== null)
        {
            throw this.pingFailure;
        }
    }

    public onDeath(notifyDeath: (error: DatabaseError) => void): void
    {
        if (this.announcedDeath !== null)
        {
            notifyDeath(this.announcedDeath);

            return;
        }

        this.deathListeners.push(notifyDeath);
    }

    public isEncrypted(): boolean
    {
        return this.encrypted;
    }

    public async close(): Promise<void>
    {
        this.closeCalls += 1;

        if (this.closeFailure !== null)
        {
            throw this.closeFailure;
        }

        this.isClosedDeliberately = true;
    }

    /**
     * The real adapter rejects work on a closed or dead client with a
     * connection-loss translation; the fake mirrors that with a fresh
     * error per attempt, the announced death riding in `cause` when
     * one exists.
     */
    private rejectWhenUnusable(): void
    {
        if (this.isClosedDeliberately)
        {
            throw new ConnectionLostError(
                this.targetDescription,
                "the fake connection was closed and is not queryable"
            );
        }

        if (this.announcedDeath !== null)
        {
            throw new ConnectionLostError(
                this.targetDescription,
                "the fake connection has died and is not queryable",
                { cause: this.announcedDeath }
            );
        }
    }

    private async applyExecuteLatency(): Promise<void>
    {
        if (this.executeLatencyMs > 0)
        {
            await Bun.sleep(this.executeLatencyMs);
        }
    }
}
