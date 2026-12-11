import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LockNotAvailableError } from "#voltis/modules/Database/Errors/LockNotAvailableError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { StatementTimeoutError } from "#voltis/modules/Database/Errors/StatementTimeoutError";
import { waitUntil, withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";

/**
 * Row locks, proven where they are actually enforced. A lock is not a
 * property of a statement — it is a state the SERVER holds for the
 * life of a transaction — so nothing about it can be observed against
 * a fake: whether two strengths conflict, whether `noWait` fails
 * immediately, whether `skipLocked` steps around a held row, and
 * whether a narrowed `of` leaves another table free are all answers
 * only Postgres has.
 *
 * Each case choreographs a RIVAL session that takes a lock and holds
 * it, and every one releases that session in a `finally`: a rival
 * left in a transaction would hold its row for the rest of the file
 * and turn one failure into a cascade.
 *
 * Waiting is never slept on. A blocked backend is visible in
 * `pg_stat_activity` as `wait_event_type = 'Lock'`, so the cases that
 * need a wait poll for it, and the cases that must NOT wait assert
 * their own elapsed time instead.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "qb_locks" });

const APPLICATION_NAME = "voltis-live-qb-locks";
const RIVAL_APPLICATION_NAME = "voltis-live-qb-locks-rival";

const rows = table("voltis_live_qb_locks_rows", {
    id: serial().primaryKey(),
    teamId: integer("team_id"),
    value: integer(),
});

const teams = table("voltis_live_qb_locks_teams", {
    id: serial().primaryKey(),
    name: text(),
});

async function withConnection<ReturnType>(
    work: (connection: DatabaseConnection) => Promise<ReturnType>
): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: APPLICATION_NAME, withEncryption: false },
        async (connection) => await work(connection)
    );
}

/** A raw session for the other side of the choreography, always released by its caller. */
async function openRival(): Promise<DriverConnection>
{
    return await harness.openConnection({ applicationName: RIVAL_APPLICATION_NAME });
}

async function rivalExecute(rival: DriverConnection, sqlText: string): Promise<void>
{
    await rival.execute({ text: sqlText, parameters: [] });
}

/**
 * Runs `work` while a rival holds `lockSql` on row 1 inside its own
 * transaction, and rolls the rival back afterwards whatever happens.
 */
async function whileRivalHolds<ReturnType>(lockSql: string, work: () => Promise<ReturnType>): Promise<ReturnType>
{
    const rival = await openRival();

    try
    {
        await rivalExecute(rival, "begin");
        await rivalExecute(rival, lockSql);

        return await work();
    }
    finally
    {
        await rivalExecute(rival, "rollback").catch(() => undefined);
        await rival.close().catch(() => undefined);
    }
}

/** How many of an application's backends are blocked on a lock right now. */
async function lockWaiterCount(applicationName: string): Promise<number>
{
    const result = await harness.adminExecute(
        "select count(*)::int as waiting from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'",
        [applicationName]
    );

    return Number(result.rows[0]?.["waiting"]);
}

/** The table-level lock modes an application's backends hold — a row lock takes RowShareLock on its table. */
async function tableLockModes(applicationName: string, tableName: string): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select l.mode from pg_locks l " +
        "join pg_stat_activity a on a.pid = l.pid " +
        "join pg_class c on c.oid = l.relation " +
        "where a.application_name = $1 and c.relname = $2",
        [applicationName, tableName]
    );

    return result.rows.map((row) => String(row["mode"]));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_qb_locks_teams (
            id serial primary key,
            name text not null
        );
        create table voltis_live_qb_locks_rows (
            id serial primary key,
            team_id integer not null,
            value integer not null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`
        truncate voltis_live_qb_locks_rows, voltis_live_qb_locks_teams restart identity cascade;
        insert into voltis_live_qb_locks_teams (name) values ('core'), ('platform');
        insert into voltis_live_qb_locks_rows (team_id, value) values (1, 10), (2, 20);
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_qb_locks_rows;
            drop table if exists voltis_live_qb_locks_teams;
        `);
    }

    await harness.stop();
});

describe("row locks against Postgres", () => {
    describe("a lock is held for the transaction, not the statement", () => {
        liveTest("a rival cannot take the row while the transaction holds it, and can as soon as it commits", async () => {
            const rival = await openRival();

            try
            {
                await withConnection(async (connection) => {
                    await connection.transaction(async (): Promise<void> => {
                        await connection.from(rows).where(rows.id.eq(1)).lockForUpdate().get();

                        await rivalExecute(rival, "begin");

                        const heldFailure = await FailureCapture.rejection(
                            () => rival.execute({
                                text: "select id from voltis_live_qb_locks_rows where id = 1 for update nowait",
                                parameters: [],
                            })
                        );

                        expect(heldFailure).toBeInstanceOf(QueryExecutionError);
                        expect((heldFailure as QueryExecutionError).sqlState).toBe("55P03");

                        await rivalExecute(rival, "rollback");
                    });
                });

                // The transaction has committed, so the row is free.
                await rivalExecute(rival, "begin");
                await rival.execute({
                    text: "select id from voltis_live_qb_locks_rows where id = 1 for update nowait",
                    parameters: [],
                });
                await rivalExecute(rival, "rollback");
            }
            finally
            {
                await rivalExecute(rival, "rollback").catch(() => undefined);
                await rival.close().catch(() => undefined);
            }
        }, 10_000);

        liveTest("re-locking a row the same transaction already holds does not wait", async () => {
            await withConnection(async (connection) => {
                await connection.transaction(async (): Promise<void> => {
                    await connection.from(rows).where(rows.id.eq(1)).lockForUpdate().get();

                    // The second lock is the same transaction's own, so
                    // `noWait` has nothing to refuse.
                    const again = await connection.from(rows).where(rows.id.eq(1)).lockForUpdate({ noWait: true }).get();

                    expect(again).toHaveLength(1);
                });
            });
        }, 10_000);
    });

    describe("the strength conflict matrix is the server's, and the builder speaks it", () => {
        liveTest.each([
            ["key share", "for key share", "lockForNoKeyUpdate", false],
            ["key share", "for key share", "lockForUpdate", true],
            ["share", "for share", "lockForNoKeyUpdate", true],
            ["share", "for share", "lockForShare", false],
        ])(
            "a rival holding %s: %s — taking it as %s conflicts: %p",
            async (_rivalLabel, rivalLockSql, ourStrength, conflicts) => {
                await whileRivalHolds(
                    `select id from voltis_live_qb_locks_rows where id = 1 ${rivalLockSql}`,
                    async () => {
                        await withConnection(async (connection) => {
                            // A refused lock aborts the transaction, so the
                            // whole span is what succeeds or fails — catching
                            // inside the callback would only meet the abort.
                            const take = (): Promise<unknown> => connection.transaction(async (): Promise<unknown> => {
                                const locking = connection.from(rows).where(rows.id.eq(1));

                                if (ourStrength === "lockForUpdate") { return await locking.lockForUpdate({ noWait: true }).get(); }
                                if (ourStrength === "lockForShare") { return await locking.lockForShare({ noWait: true }).get(); }

                                return await locking.lockForNoKeyUpdate({ noWait: true }).get();
                            });

                            if (conflicts === true)
                            {
                                expect(await FailureCapture.rejection(take)).toBeInstanceOf(LockNotAvailableError);

                                return;
                            }

                            expect(await take()).toHaveLength(1);
                        });
                    }
                );
            },
            10_000
        );
    });

    describe("what a lock does when the row is already held", () => {
        liveTest("noWait fails AT ONCE with the typed error, and the connection is untouched by it", async () => {
            await whileRivalHolds(
                "select id from voltis_live_qb_locks_rows where id = 1 for update",
                async () => {
                    await withConnection(async (connection) => {
                        const startedAt = performance.now();
                        const rejection = await FailureCapture.rejection(
                            () => connection.transaction(async (): Promise<void> => {
                                await connection.from(rows).where(rows.id.eq(1)).lockForUpdate({ noWait: true }).get();
                            })
                        );

                        expect(performance.now() - startedAt).toBeLessThan(1_000);
                        expect(rejection).toBeInstanceOf(LockNotAvailableError);
                        expect((rejection as QueryExecutionError).sqlState).toBe("55P03");
                        expect((rejection as Error).message).toContain("could not obtain lock");

                        // The refusal was the statement's, never the
                        // connection's: the next one runs on it.
                        expect(await connection.from(rows).count()).toBe(2);
                    });
                }
            );
        }, 10_000);

        liveTest("skipLocked steps around the held row and answers with the rest", async () => {
            await whileRivalHolds(
                "select id from voltis_live_qb_locks_rows where id = 1 for update",
                async () => {
                    await withConnection(async (connection) => {
                        await connection.transaction(async (): Promise<void> => {
                            const available = await connection.from(rows).select(rows.id).lockForUpdate({ skipLocked: true }).get();

                            expect(available).toEqual([{ id: 2 }] as never);
                        });
                    });
                }
            );
        }, 10_000);

        liveTest("lockTimeoutMs waits, then fails with the SAME typed error a nowait gives", async () => {
            await whileRivalHolds(
                "select id from voltis_live_qb_locks_rows where id = 1 for update",
                async () => {
                    await withConnection(async (connection) => {
                        const startedAt = performance.now();
                        const rejection = await FailureCapture.rejection(
                            () => connection.transaction(
                                async (): Promise<void> => {
                                    await connection.from(rows).where(rows.id.eq(1)).lockForUpdate().get();
                                },
                                { lockTimeoutMs: 200 }
                            )
                        );
                        const elapsedMs = performance.now() - startedAt;

                        expect(rejection).toBeInstanceOf(LockNotAvailableError);
                        expect(elapsedMs).toBeGreaterThanOrEqual(150);
                        expect(elapsedMs).toBeLessThan(3_000);
                    });
                }
            );
        }, 10_000);

        liveTest("statementTimeoutMs cuts a lock wait as a CANCELLED statement, and the connection survives it", async () => {
            // The same wait, bounded by a different setting — and the
            // class differs because what the server did differs: it
            // cancelled the statement rather than refusing the lock.
            await whileRivalHolds(
                "select id from voltis_live_qb_locks_rows where id = 1 for update",
                async () => {
                    await withConnection(async (connection) => {
                        const rejection = await FailureCapture.rejection(
                            () => connection.transaction(
                                async (): Promise<void> => {
                                    await connection.from(rows).where(rows.id.eq(1)).lockForUpdate().get();
                                },
                                { statementTimeoutMs: 200 }
                            )
                        );

                        expect(rejection).toBeInstanceOf(StatementTimeoutError);
                        expect((rejection as QueryExecutionError).sqlState).toBe("57014");

                        // Outside the settled transaction, on the same
                        // pooled connection.
                        expect(await connection.from(rows).count()).toBe(2);
                    });
                }
            );
        }, 10_000);

        liveTest("a waiting backend is VISIBLE as a lock wait while it waits", async () => {
            await whileRivalHolds(
                "select id from voltis_live_qb_locks_rows where id = 1 for update",
                async () => {
                    await withConnection(async (connection) => {
                        const blocked = connection.transaction(
                            async (): Promise<void> => {
                                await connection.from(rows).where(rows.id.eq(1)).lockForUpdate().get();
                            },
                            { lockTimeoutMs: 2_000 }
                        ).catch(() => undefined);

                        await waitUntil(
                            async () => await lockWaiterCount(APPLICATION_NAME) > 0,
                            "the locking select is blocked on the rival's lock"
                        );

                        await blocked;
                    });
                }
            );
        }, 10_000);
    });

    describe("what a lock covers", () => {
        liveTest("`of` narrows the lock to the named table, leaving the joined one free", async () => {
            await withConnection(async (connection) => {
                await connection.transaction(async (): Promise<void> => {
                    await connection
                        .from(rows)
                        .innerJoin(teams, rows.teamId.eq(teams.id as never))
                        .where(rows.id.eq(1))
                        .lockForUpdate({ of: [rows] })
                        .get();

                    const rival = await openRival();

                    try
                    {
                        await rivalExecute(rival, "begin");

                        // The joined team row was never locked.
                        await rival.execute({
                            text: "select id from voltis_live_qb_locks_teams where id = 1 for update nowait",
                            parameters: [],
                        });

                        const heldFailure = await FailureCapture.rejection(
                            () => rival.execute({
                                text: "select id from voltis_live_qb_locks_rows where id = 1 for update nowait",
                                parameters: [],
                            })
                        );

                        expect(heldFailure).toBeInstanceOf(LockNotAvailableError);
                    }
                    finally
                    {
                        await rivalExecute(rival, "rollback").catch(() => undefined);
                        await rival.close().catch(() => undefined);
                    }
                });
            });
        }, 10_000);

        liveTest.each([
            [
                "a subquery source",
                (connection: DatabaseConnection): Promise<unknown> =>
                {
                    const locked = connection.from(rows).select(rows.id).where(rows.id.eq(1)).lockForUpdate();

                    return connection.from(teams).where(teams.id.in(locked.single() as never)).get();
                },
            ],
            [
                "a with-clause member",
                (connection: DatabaseConnection): Promise<unknown> =>
                {
                    const locked = connection.from(rows).select(rows.id).where(rows.id.eq(1)).lockForUpdate().as("locked");

                    return connection.with(locked).from(locked).get();
                },
            ],
        ])("a lock nested in %s is really taken — the server holds it for the transaction", async (_label, run) => {
            await withConnection(async (connection) => {
                await connection.transaction(async (): Promise<void> => {
                    await run(connection);

                    expect(await tableLockModes(APPLICATION_NAME, "voltis_live_qb_locks_rows")).toContain("RowShareLock");
                });
            });
        }, 10_000);
    });

    describe("a read-only transaction", () => {
        liveTest("refuses a locking select — the server's own read-only rule, reached through the builder", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.transaction(
                        async (): Promise<void> => {
                            await connection.from(rows).where(rows.id.eq(1)).lockForUpdate().get();
                        },
                        { readOnly: true }
                    )
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("25006");
        }, 10_000);
    });
});
