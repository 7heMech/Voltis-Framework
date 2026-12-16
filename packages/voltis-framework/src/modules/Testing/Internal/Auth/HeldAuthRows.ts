import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";
import type { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { backendStates, waitForValue } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";

/**
 * Rows of auth's tables locked by a transaction of a live case's own,
 * which `AuthLiveStore.holdRowsOf()` opens, or a whole table locked
 * against writes, which `AuthLiveStore.holdTable()` opens. A request
 * that locks one of those rows, or writes to that table, waits behind
 * the hold in Postgres, so a case can line up requests made at once at
 * the lock they take, see every one of them waiting there, and only
 * then let them go on, one at a time. That is how a case shows the lock
 * decides what each request comes to, and not the order the requests
 * happened to run in.
 *
 * The hold's own connection is the harness's, named apart from any
 * app's, so it is never counted among the app's waiting requests.
 * Every hold is released by the case that made it, in a `finally`: a
 * request still waiting when its app shuts down would hold the shutdown
 * up.
 */
export class HeldAuthRows
{
    public static readonly displayName: string = "HeldAuthRows";

    /** How long `waitForWaiters()` waits when a case names no limit. */
    public static readonly WAITER_WAIT_MS: number = 5_000;

    private isReleased: boolean = false;

    public constructor(
        private readonly harness: LiveDatabaseHarness,
        private readonly connection: DriverConnection,

        /**
         * How many rows the hold locked one by one: one at least for
         * `holdRowsOf()`, which refuses a hold of none, and none for
         * `holdTable()`, whose lock is on the table itself.
         */
        public readonly heldRowCount: number
    ) {}

    /**
     * Waits until `count` connections of the app named `applicationName`
     * in `pg_stat_activity` wait on a lock, which they do behind this
     * hold, or behind a request that is itself waiting behind it. Fails
     * naming the count after `ceilingMs`.
     */
    public async waitForWaiters(applicationName: string, count: number, ceilingMs: number = HeldAuthRows.WAITER_WAIT_MS): Promise<void>
    {
        await waitForValue(
            async () => (await backendStates(this.harness, applicationName)).filter((backend) => backend.waitEventType === "Lock").length,
            (waitingCount) => waitingCount >= count,
            `${count} connection(s) of '${applicationName}' wait on a lock`,
            ceilingMs
        );
    }

    /**
     * Ends the hold's transaction, which lets every request waiting
     * behind it go on, and closes its connection. A second call does
     * nothing, so a case can release in its body and again in a
     * `finally`.
     */
    public async release(): Promise<void>
    {
        if (this.isReleased)
        {
            return;
        }

        this.isReleased = true;

        try
        {
            await this.connection.execute({ text: "commit", parameters: [] });
        }
        finally
        {
            await this.connection.close();
        }
    }

    /**
     * Waits until each of `requests` waits on a lock, releases the hold,
     * and answers what each request came to, in the order given. Every
     * request has settled before this answers or throws, so none is left
     * running after the case: a wait that runs out releases the hold
     * first and is then thrown, and a request that failed is thrown once
     * the others have settled.
     */
    public async releaseWhenAllWait<AnswerType>(
        applicationName: string,
        requests: readonly Promise<AnswerType>[],
        ceilingMs: number = HeldAuthRows.WAITER_WAIT_MS
    ): Promise<readonly AnswerType[]>
    {
        let settledRequests: readonly PromiseSettledResult<AnswerType>[] = [];

        try
        {
            await this.waitForWaiters(applicationName, requests.length, ceilingMs);
        }
        finally
        {
            await this.release();
            settledRequests = await Promise.allSettled(requests);
        }

        const answers: AnswerType[] = [];
        const failures: unknown[] = [];

        for (const settledRequest of settledRequests)
        {
            if (settledRequest.status === "fulfilled")
            {
                answers.push(settledRequest.value);
            }
            else
            {
                failures.push(settledRequest.reason);
            }
        }

        if (failures.length > 0)
        {
            throw new AggregateError(failures, `${failures.length} of the ${requests.length} requests held at the lock failed.`);
        }

        return answers;
    }
}
