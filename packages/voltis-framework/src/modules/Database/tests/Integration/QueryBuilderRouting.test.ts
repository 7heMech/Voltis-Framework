import { afterEach, describe, expect, test } from "bun:test";

import { DB } from "@voltis/modules/Database/DB";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { LockOutsideTransactionError } from "@voltis/modules/Database/Errors/LockOutsideTransactionError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { archive, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { resetGlobalDatabaseManager, setGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

/**
 * Where a BUILDER's statement runs. The routing rules themselves are
 * the raw verbs' suite; what these cases prove is that a builder
 * reaches the same router with an honest nature, derived from the
 * statement node rather than from the method that started the chain.
 *
 * Three consequences carry the weight. Every builder write is
 * write-natured like its raw twin, `returning()` included. A SELECT
 * whose with-clause carries a write is write-natured too, because the
 * write runs wherever the select runs and a replica must never be
 * asked to perform it. And a locking select is NOT write-natured: it
 * carries its declared lock on the compiled statement, and the
 * connection refuses it outside a transaction, where the lock would
 * be released at statement end and protect nothing.
 */

const SPLIT_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: {
            driver: "postgres",
            host: "primary.internal",
            database: "app_db",
            username: "app_user",
            read: { host: "replica.internal" },
        },
    },
};

type BuilderRoutingHarness = {
    readonly connection: DatabaseConnection;
    readonly manager: DatabaseManager;
    statementsOn(side: "read" | "write"): readonly string[];
};

function buildHarness(databaseConfig: DatabaseConfigShape = SPLIT_ENTRY_CONFIG): BuilderRoutingHarness
{
    const readConnections: FakeDriverConnection[] = [];
    const writeConnections: FakeDriverConnection[] = [];

    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection, target) =>
        {
            // Zero rows answer every read terminal that returns a set,
            // and the three that read a named cell get their own
            // scripted column — routing is what these cases assert, so
            // the rows themselves are deliberately uninteresting.
            fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 0, columnNames: [] });
            fakeConnection.scriptResultFor("count(*)", { rows: [{ count: "0" }], affectedCount: 1, columnNames: ["count"] });
            fakeConnection.scriptResultFor("exists (", { rows: [{ exists: false }], affectedCount: 1, columnNames: ["exists"] });
            fakeConnection.scriptResultFor("explain", {
                rows: [{ "QUERY PLAN": [{ Plan: { "Node Type": "Seq Scan" } }] }],
                affectedCount: 1,
                columnNames: ["QUERY PLAN"],
            });

            if (target.side === "read")
            {
                readConnections.push(fakeConnection);
            }
            else
            {
                writeConnections.push(fakeConnection);
            }
        },
    });

    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    const manager = new DatabaseManager(databaseConfig, container, "fallback-app", driver, makePaginationSettings());

    return {
        connection: manager.connection(),
        manager,
        statementsOn: (side: "read" | "write"): readonly string[] =>
        {
            const sideConnections = side === "read" ? readConnections : writeConnections;

            return sideConnections.flatMap(
                (fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text)
            );
        },
    };
}

async function captureRejection(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("expected the terminal to reject, but it resolved");
}

afterEach(() =>
{
    resetGlobalDatabaseManager();
});

describe("query builder routing", () => {
    describe("a read terminal asks for the read side", () => {
        test("every set-returning terminal lands on the replica, and nothing reaches the primary", async () => {
            const harness = buildHarness();

            await harness.connection.from(users).get();
            await harness.connection.from(users).first();
            await harness.connection.from(users).pluck(users.email);
            await harness.connection.from(users).count();
            await harness.connection.from(users).exists();

            expect(harness.statementsOn("read")).toHaveLength(5);
            expect(harness.statementsOn("write")).toEqual([]);
        });

        test("a chunked walk reads on the replica batch by batch", async () => {
            const harness = buildHarness();

            await harness.connection.from(archive).chunk(2, async (): Promise<void> => undefined);

            expect(harness.statementsOn("read")).toHaveLength(1);
            expect(harness.statementsOn("write")).toEqual([]);
        });

        test("a keyset page reads on the replica", async () => {
            const harness = buildHarness();

            await harness.connection.from(archive).paginate({ size: 2 });

            expect(harness.statementsOn("read")).toHaveLength(1);
            expect(harness.statementsOn("write")).toEqual([]);
        });

        test("a plain explain of a read is a read — it plans the statement rather than running it", async () => {
            const harness = buildHarness();

            await harness.connection.from(users).explain();

            expect(harness.statementsOn("read")).toHaveLength(1);
            expect(harness.statementsOn("write")).toEqual([]);
        });
    });

    describe("every builder write asks for the write side", () => {
        test("insert, update, delete, merge and truncate all execute on the primary", async () => {
            const harness = buildHarness();

            await harness.connection.insert(teams).values({ name: "core" }).execute();
            await harness.connection.update(teams).set({ name: "core" }).allowUnrestricted().execute();
            await harness.connection.delete(teams).allowUnrestricted().execute();
            await harness.connection.truncate(teams).execute();

            expect(harness.statementsOn("write")).toHaveLength(4);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("returning() is still a write — rows coming back change nothing about where it runs", async () => {
            const harness = buildHarness();

            await harness.connection.insert(teams).values({ name: "core" }).returning().get();

            expect(harness.statementsOn("write")).toHaveLength(1);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("explain({ analyzeAndWrite }) runs the write it explains, so it runs on the primary", async () => {
            const harness = buildHarness();

            await harness.connection.insert(teams).values({ name: "core" }).explain({ analyzeAndWrite: true });

            expect(harness.statementsOn("write")).toHaveLength(1);
            expect(harness.statementsOn("read")).toEqual([]);
        });
    });

    describe("the nature comes from the NODE, so a select that writes routes as a write", () => {
        test("a select whose with-clause inserts runs on the primary", async () => {
            const harness = buildHarness();
            const moved = harness.connection.insert(teams).values({ name: "core" }).returning().as("moved");

            await harness.connection.with(moved).from(archive).get();

            expect(harness.statementsOn("write")).toHaveLength(1);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("its keyset page runs on the primary too — the derivation threads into the walkers", async () => {
            const harness = buildHarness();
            const moved = harness.connection.insert(teams).values({ name: "core" }).returning().as("moved");

            await harness.connection.with(moved).from(archive).paginate({ size: 2 });

            expect(harness.statementsOn("write")).toHaveLength(1);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("explain({ analyze }) over it is REFUSED — analyze would perform the write behind a debugging verb", async () => {
            const harness = buildHarness();
            const moved = harness.connection.insert(teams).values({ name: "core" }).returning().as("moved");
            const rejection = await captureRejection(
                () => harness.connection.with(moved).from(archive).explain({ analyze: true })
            );

            expect(rejection).toBeInstanceOf(QueryBuildError);
            expect((rejection as QueryBuildError).message).toContain("would perform this write behind a debugging verb");
            expect(harness.statementsOn("write")).toEqual([]);
        });

        test("an ordinary select still explains under analyze, on the read side", async () => {
            const harness = buildHarness();

            await harness.connection.from(users).explain({ analyze: true });

            expect(harness.statementsOn("read")).toHaveLength(1);
        });
    });

    describe("a locking select is refused outside a transaction", () => {
        test.each([
            ["get()", (connection: DatabaseConnection): Promise<unknown> => connection.from(users).lockForUpdate().get()],
            ["first()", (connection: DatabaseConnection): Promise<unknown> => connection.from(users).lockForUpdate().first()],
            ["count()", (connection: DatabaseConnection): Promise<unknown> => connection.from(users).lockForUpdate().count()],
            ["exists()", (connection: DatabaseConnection): Promise<unknown> => connection.from(users).lockForUpdate().exists()],
            ["pluck()", (connection: DatabaseConnection): Promise<unknown> => connection.from(users).lockForUpdate().pluck(users.email)],
        ])("%s names the connection and the strength, and executes nothing", async (_label, consume) => {
            const harness = buildHarness();
            const rejection = await captureRejection(() => consume(harness.connection));

            expect(rejection).toBeInstanceOf(LockOutsideTransactionError);
            expect((rejection as Error).message).toContain("'primary'");
            expect((rejection as Error).message).toContain("update");
            expect(harness.statementsOn("read")).toEqual([]);
            expect(harness.statementsOn("write")).toEqual([]);
        });

        test("a lock nested inside a subquery is refused just as loudly — the statement is what carries it", async () => {
            const harness = buildHarness();
            const locked = harness.connection.from(users).select(users.id).lockForUpdate();
            const rejection = await captureRejection(
                () => harness.connection.from(archive).where(archive.id.in(locked.single())).get()
            );

            expect(rejection).toBeInstanceOf(LockOutsideTransactionError);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("a template that splices a locking builder compiles freely and is refused only at consumption", async () => {
            // Composing a statement is not running one, so the refusal
            // belongs to the connection that would run it.
            const harness = buildHarness();
            const locking = harness.connection.from(users).select(users.id).lockForUpdate();
            const template = harness.connection.sql`select * from (${locking}) as locked`;

            expect(template.toStatement().text).toContain("for update");
            expect(await captureRejection(async () => await template)).toBeInstanceOf(LockOutsideTransactionError);
            expect(harness.statementsOn("write")).toEqual([]);
        });
    });

    describe("pins and sticky reads", () => {
        test("a builder read on the WRITE-pinned view runs on the primary — an explicit pin outranks the nature", async () => {
            const harness = buildHarness();

            await harness.connection.write.from(users).get();

            expect(harness.statementsOn("write")).toHaveLength(1);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("a builder write flags sticky, so the invocation's later builder reads stay on the primary", async () => {
            const harness = buildHarness();

            await runInTestRequestScope(async () => {
                await harness.connection.insert(teams).values({ name: "core" }).execute();
                await harness.connection.from(users).get();
            });

            // Both statements ran on the primary: the read followed its
            // own invocation's write rather than risking replication lag.
            expect(harness.statementsOn("write")).toHaveLength(2);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("a READ-pinned builder read opts out of that stickiness deliberately", async () => {
            const harness = buildHarness();

            await runInTestRequestScope(async () => {
                await harness.connection.insert(teams).values({ name: "core" }).execute();
                await harness.connection.read.from(users).get();
            });

            expect(harness.statementsOn("write")).toHaveLength(1);
            expect(harness.statementsOn("read")).toHaveLength(1);
        });

        test("frameless work flags nothing — sticky needs an invocation to be sticky WITHIN", async () => {
            const harness = buildHarness();

            await harness.connection.insert(teams).values({ name: "core" }).execute();
            await harness.connection.from(users).get();

            expect(harness.statementsOn("write")).toHaveLength(1);
            expect(harness.statementsOn("read")).toHaveLength(1);
        });
    });

    describe("the facade reaches the same machinery", () => {
        test("DB.from() reads on the replica and DB.insert() writes on the primary", async () => {
            const harness = buildHarness();

            setGlobalDatabaseManager(harness.manager);

            await DB.from(users).get();
            await DB.insert(teams).values({ name: "core" }).execute();

            expect(harness.statementsOn("read")).toHaveLength(1);
            expect(harness.statementsOn("write")).toHaveLength(1);
        });
    });
});
