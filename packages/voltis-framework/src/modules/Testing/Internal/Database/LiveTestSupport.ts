import { DatabaseManagerTestWiring } from "@voltis/modules/Testing/Internal/Database/DatabaseManagerTestWiring";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { MakeEncryptionManagerOverrides } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

/**
 * The pieces every live query-builder file needs, so each one states
 * its own scenario rather than its own wiring.
 *
 * The manager is built the way an application builds it — a real
 * `PostgresDriver` over the harness's own coordinates, wired by
 * `DatabaseManagerTestWiring` as the fake database is — and is always
 * shut down, because a live file that leaked a pool would leave
 * backends on the server for the next file to trip over.
 */

export type LiveManagerOptions = {
    /** One per case, so `pg_stat_activity` can be read for exactly this manager's backends. */
    readonly applicationName: string;

    /** Registers a real Encryption manager, for the files that read or write an encrypted column. Defaults to on. */
    readonly withEncryption?: boolean;

    /** Varies the keys, for the rotation cases. */
    readonly encryptionOverrides?: MakeEncryptionManagerOverrides;

    /** Merged over the generated tree — annotations, logging and the pool's own numbers. */
    readonly databaseConfig?: Partial<DatabaseConfigShape>;

    /** The settings the cursor codec and the request reader read; `makePaginationSettings()` (`Plain` cursors) when omitted. */
    readonly paginationSettings?: PaginationSettings;

    /** Merged over the harness's connection entry — pool sizes, timeouts, a read side. */
    readonly connectionOverrides?: Record<string, unknown>;
};

/**
 * Runs `work` against a live connection built over the harness's
 * coordinates, and shuts the manager down whatever happens.
 */
export async function withLiveManager<ReturnType>(
    harness: LiveDatabaseHarness,
    options: LiveManagerOptions,
    work: (connection: DatabaseConnection, manager: DatabaseManager) => Promise<ReturnType>
): Promise<ReturnType>
{
    const { manager } = DatabaseManagerTestWiring.build({
        databaseConfig: {
            default: "primary",
            bootCheck: "off",
            connections: {
                primary: {
                    ...harness.connectionConfigEntry({ applicationName: options.applicationName }),
                    ...options.connectionOverrides,
                },
            },
            ...options.databaseConfig,
        },
        driver: new PostgresDriver(),
        fallbackApplicationName: "voltis-live-tests",
        ...(options.withEncryption === false ? {} : { encryptionManager: makeEncryptionManager(options.encryptionOverrides ?? {}) }),
        ...(options.paginationSettings === undefined ? {} : { paginationSettings: options.paginationSettings }),
    });

    try
    {
        return await work(manager.connection(), manager);
    }
    finally
    {
        await manager.shutdown();
    }
}

/**
 * Polls until the predicate holds, or fails naming what never
 * happened. Live cases synchronise on the SERVER's own state — a
 * backend appearing, a lock being waited on — never on a sleep.
 */
export async function waitUntil(
    hasHappened: () => boolean | Promise<boolean>,
    description: string,
    ceilingMs: number = 3_000
): Promise<void>
{
    const deadline = performance.now() + ceilingMs;

    while (performance.now() < deadline)
    {
        if (await hasHappened())
        {
            return;
        }

        await Bun.sleep(10);
    }

    throw new Error(`Timed out after ${ceilingMs}ms waiting until ${description}.`);
}

/**
 * Polls `read` until `isSettled` accepts what it returns, and hands
 * that value back; fails naming what never happened and the last value
 * read. For the server's own bookkeeping, which trails the client: a
 * backend leaves `pg_stat_activity` a moment after its client closes
 * the socket, so a single read taken just after a close races it.
 * Not for a ceiling sampled under load — a wait would pass it at zero.
 */
export async function waitForValue<ValueType>(
    read: () => ValueType | Promise<ValueType>,
    isSettled: (value: ValueType) => boolean,
    description: string,
    ceilingMs: number = 3_000
): Promise<ValueType>
{
    const deadline = performance.now() + ceilingMs;
    let lastValue = await read();

    while (isSettled(lastValue) === false)
    {
        if (performance.now() >= deadline)
        {
            throw new Error(`Timed out after ${ceilingMs}ms waiting until ${description}; the last value read was ${Bun.inspect(lastValue)}.`);
        }

        await Bun.sleep(10);
        lastValue = await read();
    }

    return lastValue;
}

export type BackendState = {
    readonly pid: number;
    readonly state: string;
    readonly waitEventType: string | null;
    readonly query: string;
};

/** Every backend the named application currently holds, as the server sees them. */
export async function backendStates(harness: LiveDatabaseHarness, applicationName: string): Promise<readonly BackendState[]>
{
    const result = await harness.adminExecute(
        "select pid, state, wait_event_type, query from pg_stat_activity where application_name = $1",
        [applicationName]
    );

    return result.rows.map((row) => ({
        pid: Number(row["pid"]),
        state: String(row["state"]),
        waitEventType: row["wait_event_type"] === null ? null : String(row["wait_event_type"]),
        query: String(row["query"]),
    }));
}

/** How many backends the named application holds — the cheap form of {@link backendStates}. */
export async function backendCount(harness: LiveDatabaseHarness, applicationName: string): Promise<number>
{
    return (await backendStates(harness, applicationName)).length;
}

/** Runs work expecting a rejection, and hands back what was thrown. */
export async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the call to reject, but it resolved");
}
