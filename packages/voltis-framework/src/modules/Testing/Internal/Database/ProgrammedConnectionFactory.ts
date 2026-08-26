import { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { ConnectionFactory } from "@voltis/modules/Database/Types/ConnectionFactory";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { FakeDriverConnectionOptions } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

/**
 * One creation held open by `deferCreations()` — the test settles it
 * on command, which is what makes cap counting, replacement
 * attribution, and sweep-serialisation cases deterministic instead of
 * timing-dependent.
 */
export type PendingCreation = {
    /** Builds the fake connection, resolves the held creation with it, and returns it. */
    readonly settleWithNewConnection: () => FakeDriverConnection;

    /** Rejects the held creation. */
    readonly failWith: (error: Error) => void;
};

/**
 * A scripted `ConnectionFactory` for pool-level tests: each call
 * builds a fresh `FakeDriverConnection` (immediately by default),
 * with two levers — a queue of one-shot creation failures consumed
 * before anything is built, and a deferred mode that parks every
 * later creation in `pendingCreations` until the test settles it.
 *
 * The pool under test treats this exactly like the driver-backed
 * factory the manager wires in production: creation failures reject
 * with whatever error was queued, and nothing here retries — retry
 * and healing policy is the pool's own behaviour under test.
 */
export class ProgrammedConnectionFactory
{
    /** The bound factory handed to `ConnectionPool` — one creation per call. */
    public readonly factory: ConnectionFactory = async (): Promise<DriverConnection> => this.createOnce();

    private readonly builtLog: FakeDriverConnection[] = [];
    private readonly pendingLog: PendingCreation[] = [];
    private readonly queuedFailures: Error[] = [];
    private isDeferring = false;
    private creationCalls = 0;

    public constructor(
        private readonly connectionOptions: FakeDriverConnectionOptions = {},
        private readonly configureNewConnection: ((connection: FakeDriverConnection) => void) | null = null
    ) {}

    /** How many creations the pool has requested, failures and pending included. */
    public get creationCount(): number
    {
        return this.creationCalls;
    }

    /** Every fake connection built, in creation order. */
    public get builtConnections(): readonly FakeDriverConnection[]
    {
        return this.builtLog;
    }

    /**
     * Deferred creations in arrival order. Entries stay listed after
     * settling — index by arrival, settle each at most once.
     */
    public get pendingCreations(): readonly PendingCreation[]
    {
        return this.pendingLog;
    }

    /** Park every later creation until the test settles it. */
    public deferCreations(): this
    {
        this.isDeferring = true;

        return this;
    }

    /**
     * Queue a one-shot failure: the next creation call rejects with
     * it (consumed before deferral or building). Queue several to
     * fail several consecutive creations.
     */
    public queueCreationFailure(error: Error): this
    {
        this.queuedFailures.push(error);

        return this;
    }

    private createOnce(): Promise<DriverConnection>
    {
        this.creationCalls += 1;

        const queuedFailure = this.queuedFailures.shift();

        if (queuedFailure !== undefined)
        {
            return Promise.reject(queuedFailure);
        }

        if (this.isDeferring)
        {
            return this.holdCreationOpen();
        }

        return Promise.resolve(this.buildConnection());
    }

    private holdCreationOpen(): Promise<DriverConnection>
    {
        return new Promise<DriverConnection>((resolveCreation, rejectCreation) =>
        {
            this.pendingLog.push({
                settleWithNewConnection: (): FakeDriverConnection =>
                {
                    const connection = this.buildConnection();
                    resolveCreation(connection);

                    return connection;
                },
                failWith: (error: Error): void =>
                {
                    rejectCreation(error);
                },
            });
        });
    }

    private buildConnection(): FakeDriverConnection
    {
        const connection = new FakeDriverConnection(this.connectionOptions);

        if (this.configureNewConnection !== null)
        {
            this.configureNewConnection(connection);
        }

        this.builtLog.push(connection);

        return connection;
    }
}
