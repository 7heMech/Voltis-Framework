import { DatabaseManagerTestWiring } from "#voltis/modules/Testing/Internal/Database/DatabaseManagerTestWiring";
import { PostgresDriver } from "#voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import type { DatabaseConfigShape } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { PaginationSettings } from "#voltis/modules/Pagination/PaginationSettings";
import type { WiredDatabaseManager } from "#voltis/modules/Testing/Internal/Database/DatabaseManagerTestWiring";
import type { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { MakeEncryptionManagerOverrides } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";

/**
 * The pieces the live files need, so each one states its own scenario
 * rather than its own wiring.
 *
 * The manager is built the way an application builds it — a real
 * `PostgresDriver` over the harness's own coordinates, wired by
 * `DatabaseManagerTestWiring` as the fake database is — and is always
 * shut down, because a live file that leaked a pool would leave
 * backends on the server for the next file to trip over. The ORM's
 * files bind it with the unit-of-work engine, through `LiveUnitOfWork`.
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
 * A manager wired over the harness's coordinates, with the container it
 * resolves through and the `database.*` tree it was built from — what
 * the live unit of work builds its engine's settings from.
 */
export type WiredLiveManager = WiredDatabaseManager & {
    readonly databaseConfig: DatabaseConfigShape;
};

/**
 * Builds a manager over the harness's coordinates: the connection entry
 * `primary`, under the case's application name, as the default. The
 * caller owns shutting it down.
 */
export function wireLiveManager(harness: LiveDatabaseHarness, options: LiveManagerOptions): WiredLiveManager
{
    const databaseConfig: DatabaseConfigShape = {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: {
                ...harness.connectionConfigEntry({ applicationName: options.applicationName }),
                ...options.connectionOverrides,
            },
        },
        ...options.databaseConfig,
    };
    const wired = DatabaseManagerTestWiring.build({
        databaseConfig: databaseConfig,
        driver: new PostgresDriver(),
        fallbackApplicationName: "voltis-live-tests",
        ...(options.withEncryption === false ? {} : { encryptionManager: makeEncryptionManager(options.encryptionOverrides ?? {}) }),
        ...(options.paginationSettings === undefined ? {} : { paginationSettings: options.paginationSettings }),
    });

    return { ...wired, databaseConfig: databaseConfig };
}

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
    const { manager } = wireLiveManager(harness, options);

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

/**
 * The named application's backend while it waits on a lock, once one
 * does: how a live case knows a statement it started is blocked, rather
 * than guessing with a delay.
 */
export async function backendWaitingOnLock(harness: LiveDatabaseHarness, applicationName: string): Promise<BackendState>
{
    const states = await waitForValue(
        async () => await backendStates(harness, applicationName),
        (backends) => backends.some((backend) => backend.waitEventType === "Lock"),
        `a backend of '${applicationName}' waits on a lock`
    );

    return states.find((backend) => backend.waitEventType === "Lock") as BackendState;
}

/** How many backends the named application holds — the cheap form of {@link backendStates}. */
export async function backendCount(harness: LiveDatabaseHarness, applicationName: string): Promise<number>
{
    return (await backendStates(harness, applicationName)).length;
}
