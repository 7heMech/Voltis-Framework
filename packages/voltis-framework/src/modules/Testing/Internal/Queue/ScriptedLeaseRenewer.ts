import type { LeaseRenewer } from "#voltis/modules/Queue/Drivers/LeaseRenewer";
import type { JobLease } from "#voltis/modules/Queue/Types/JobLease";
import type { LeaseSettlement } from "#voltis/modules/Queue/Types/JobSettlement";

/**
 * What one renewal answers: a settlement, a failure it rejects with, or
 * `hang`, a renewal that waits until the test releases it.
 */
export type ScriptedRenewal = LeaseSettlement | Error | "hang";

export type ScriptedLeaseRenewerOptions = {
    /** The failure `open()` rejects with, as a thread that cannot reach its store meets; none when absent. */
    readonly openFailure?: Error;

    /** The failure `close()` rejects with; none when absent. */
    readonly closeFailure?: Error;

    /**
     * Whether `open()` waits until the test calls `releaseOpen()`, as a
     * slow connection does, so a test sees a thread that is still
     * starting. `false` when absent.
     */
    readonly opensWhenReleased?: boolean;
};

/**
 * A lease renewer for a lease thread run in-process: it reaches no store,
 * answers each renewal as the test scripts it, `settled` once the script
 * runs out, and records every lease it was asked to renew, so a test sees
 * when renewals happen and when they stop.
 */
export class ScriptedLeaseRenewer implements LeaseRenewer
{
    public static readonly displayName: string = "ScriptedLeaseRenewer";

    private readonly script: ScriptedRenewal[] = [];
    private readonly renewedLeases: JobLease[] = [];
    private readonly hungRenewals: PromiseWithResolvers<LeaseSettlement>[] = [];
    private readonly openGate: PromiseWithResolvers<void> = Promise.withResolvers<void>();
    private openCallCount: number = 0;
    private closeCallCount: number = 0;

    public constructor(private readonly options: ScriptedLeaseRenewerOptions = {}) {}

    /** Answers the next renewals with `answers`, in order. */
    public answerNext(...answers: readonly ScriptedRenewal[]): this
    {
        this.script.push(...answers);

        return this;
    }

    /** Every lease renewed so far, in order, a hung renewal's included. */
    public get renewals(): readonly JobLease[]
    {
        return this.renewedLeases;
    }

    public get opens(): number
    {
        return this.openCallCount;
    }

    public get closes(): number
    {
        return this.closeCallCount;
    }

    /** How many renewals are waiting to be released. */
    public get hungCount(): number
    {
        return this.hungRenewals.length;
    }

    /** Lets the oldest hung renewal answer `settlement`; fails when none is waiting. */
    public releaseHung(settlement: LeaseSettlement): void
    {
        this.takeOldestHung().resolve(settlement);
    }

    /** Makes the oldest hung renewal reject with `failure`, as a store that gave out mid-statement does; fails when none is waiting. */
    public failHung(failure: Error): void
    {
        this.takeOldestHung().reject(failure);
    }

    private takeOldestHung(): PromiseWithResolvers<LeaseSettlement>
    {
        const hung = this.hungRenewals.shift();

        if (hung === undefined)
        {
            throw new Error("No renewal is hung, so there is nothing to release.");
        }

        return hung;
    }

    /** Lets an `open()` waiting under `opensWhenReleased` finish, now or as soon as it is called. */
    public releaseOpen(): void
    {
        this.openGate.resolve();
    }

    public async open(): Promise<void>
    {
        this.openCallCount += 1;

        if (this.options.opensWhenReleased === true)
        {
            await this.openGate.promise;
        }

        if (this.options.openFailure !== undefined)
        {
            throw this.options.openFailure;
        }
    }

    public async renew(lease: JobLease): Promise<LeaseSettlement>
    {
        this.renewedLeases.push(lease);

        const answer = this.script.shift() ?? "settled";

        if (answer instanceof Error)
        {
            throw answer;
        }

        if (answer === "hang")
        {
            const hung = Promise.withResolvers<LeaseSettlement>();

            this.hungRenewals.push(hung);

            return await hung.promise;
        }

        return answer;
    }

    public async close(): Promise<void>
    {
        this.closeCallCount += 1;

        if (this.options.closeFailure !== undefined)
        {
            throw this.options.closeFailure;
        }
    }
}
