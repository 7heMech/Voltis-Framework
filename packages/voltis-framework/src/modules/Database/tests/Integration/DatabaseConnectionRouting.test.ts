import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";

// A transaction logs as it settles, so the logger must exist before one runs.
ensureTestLoggerBootstrapped();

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

/** The split entry with read-your-writes switched off. */
const NON_STICKY_SPLIT_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: {
            driver: "postgres",
            host: "primary.internal",
            database: "app_db",
            username: "app_user",
            sticky: false,
            read: { host: "replica.internal" },
        },
    },
};

const SINGLE_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
    },
};

type RoutingHarness = {
    readonly connection: DatabaseConnection;
    readonly readConnections: readonly FakeDriverConnection[];
    readonly writeConnections: readonly FakeDriverConnection[];
    statementsOn(side: "read" | "write"): readonly string[];
};

function buildRoutingHarness(databaseConfig: DatabaseConfigShape): RoutingHarness
{
    // Every verb can run against the same scripted row, so
    // scalar/selectOne always have something to answer with.
    const database = FakeDatabase.create({
        databaseConfig: databaseConfig,
        fallbackApplicationName: "fallback-app",
        defaultResult: { rows: [{ answer: 1 }], affectedCount: 1 },
    });

    return {
        connection: database.manager.connection(),
        readConnections: database.connectionsOn("read"),
        writeConnections: database.connectionsOn("write"),
        statementsOn: (side: "read" | "write"): readonly string[] =>
            database.statements({ side: side }).map((statement) => statement.text),
    };
}

/**
 * Runs `work` as a job's attempt runs: in a JOB frame with no parent,
 * over a store of its own. The channel context is an empty object, since
 * routing reads a frame's channel and store, never its context.
 */
async function runInJobAttempt(work: () => Promise<void>): Promise<void>
{
    await RequestScope.run(
        {
            requestScopedInstanceStore: new RequestScopedInstanceStore(),
            channel: RequestScopeChannel.JOB,
            channelContext: {},
            parentFrame: null,
        },
        work
    );
}

type InterleavedOperation = "write" | "read";

/**
 * The minimum number of microtasks between the leading operation's start
 * and the other's. Two first resolutions of the frame's request state
 * can only overlap for the few microtasks between its cache miss and its
 * store write, so the sweep runs well past that window and stays
 * meaningful if the number of awaits on the resolution path changes.
 */
const INTERLEAVING_OFFSETS_IN_MICROTASKS: readonly number[] = Array.from({ length: 16 }, (_, offset) => offset);

async function yieldMicrotasks(microtaskCount: number): Promise<void>
{
    for (let yielded = 0; yielded < microtaskCount; yielded += 1)
    {
        await Promise.resolve();
    }
}

function startInterleavedOperation(harness: RoutingHarness, operation: InterleavedOperation): Promise<unknown>
{
    if (operation === "write")
    {
        return harness.connection.insert("the interleaved write");
    }

    return harness.connection.select("the interleaved read");
}

/**
 * Open a fresh frame whose FIRST two operations interleave — the leading
 * one starts, the other follows `offsetInMicrotasks` later, both still
 * resolving the frame's request state — then, once both have settled,
 * run a follow-up read and report the side that served it. The frame
 * wrote before the follow-up began, so read-your-writes requires the
 * write side at every offset.
 */
async function sideServingFollowUpReadAfterInterleaving(
    leadingOperation: InterleavedOperation,
    offsetInMicrotasks: number
): Promise<"read" | "write">
{
    const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);
    const followingOperation: InterleavedOperation = leadingOperation === "write" ? "read" : "write";

    await runInTestRequestScope(async () =>
    {
        const leading = startInterleavedOperation(harness, leadingOperation);
        await yieldMicrotasks(offsetInMicrotasks);
        const following = startInterleavedOperation(harness, followingOperation);

        await Promise.all([leading, following]);
        await harness.connection.select("the follow-up read");
    });

    if (harness.statementsOn("write").includes("the follow-up read"))
    {
        return "write";
    }

    if (harness.statementsOn("read").includes("the follow-up read"))
    {
        return "read";
    }

    throw new Error("The follow-up read ran on neither side — the interleaving harness itself is broken.");
}

describe("DatabaseConnection routing", () => {
    describe("the verb → side matrix (frameless, split entry)", () => {
        test("read-natured verbs land on the read side; every write verb, statement() and unsafeRaw land on the write side", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await harness.connection.select("select rows");
            await harness.connection.selectOne("select one row");
            await harness.connection.scalar("select one value");

            await harness.connection.insert("insert a row");
            await harness.connection.update("update a row");
            await harness.connection.delete("delete a row");
            await harness.connection.insertReturning("insert giving back");
            await harness.connection.updateReturning("update giving back");
            await harness.connection.deleteReturning("delete giving back");
            await harness.connection.statement("run a statement");
            await harness.connection.unsafeRaw("raw script one; raw script two");

            expect(harness.statementsOn("read")).toEqual([
                "select rows",
                "select one row",
                "select one value",
            ]);
            expect(harness.statementsOn("write")).toEqual([
                "insert a row",
                "update a row",
                "delete a row",
                "insert giving back\nreturning *",
                "update giving back\nreturning *",
                "delete giving back\nreturning *",
                "run a statement",
            ]);
            // unsafeRaw travels the simple protocol verbatim — never
            // the compiled-statement path.
            expect(harness.writeConnections[0].executedRawTexts).toEqual(["raw script one; raw script two"]);
        });

        test("the zero-interpolation asymmetry is deliberate: sql`select 1` routes WRITE while select(\"select 1\") routes read", async () => {
            // Templates are never parsed to guess intent — a tagged
            // statement is treated as a potential write regardless of
            // its text, while the select() verb declares its nature.
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await harness.connection.sql`select 1`;
            await harness.connection.select("select 1");

            expect(harness.statementsOn("write")).toEqual(["select 1"]);
            expect(harness.statementsOn("read")).toEqual(["select 1"]);
        });
    });

    describe("pinned views", () => {
        test("pins beat verb nature in both directions", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await harness.connection.read.insert("insert forced onto the read side");
            await harness.connection.write.select("select forced onto the write side");

            expect(harness.statementsOn("read")).toEqual(["insert forced onto the read side"]);
            expect(harness.statementsOn("write")).toEqual(["select forced onto the write side"]);
        });

        test("pinned views are cached per connection and share its pools — no parallel pool universe", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            expect(harness.connection.read).toBe(harness.connection.read);
            expect(harness.connection.write).toBe(harness.connection.write);

            await harness.connection.select("base select");
            await harness.connection.read.select("view select");

            // Both selects rode the SAME physical read connection —
            // the view acquired from the base's pool, not its own.
            expect(harness.readConnections).toHaveLength(1);
            expect(harness.readConnections[0].executedStatements.map((statement) => statement.text))
                .toEqual(["base select", "view select"]);
        });

        test("on a single-pool entry the read pin falls back to the one pool that exists", async () => {
            const harness = buildRoutingHarness(SINGLE_ENTRY_CONFIG);

            await harness.connection.read.select("pinned read on a single pool");

            expect(harness.readConnections).toHaveLength(0);
            expect(harness.statementsOn("write")).toEqual(["pinned read on a single pool"]);
        });
    });

    describe("sticky read-your-writes across the assembled stack", () => {
        test("within one frame a write pulls later reads to the write side; the next frame reads from the replica again", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await runInTestRequestScope(async () =>
            {
                await harness.connection.insert("the write that flags");
                await harness.connection.select("read after write");
            });

            await runInTestRequestScope(async () =>
            {
                await harness.connection.select("read in a fresh frame");
            });

            expect(harness.statementsOn("write")).toEqual(["the write that flags", "read after write"]);
            expect(harness.statementsOn("read")).toEqual(["read in a fresh frame"]);
        });

        test("a write's sticky flag survives however the frame's first write and read interleave — a concurrent read never orphans it", async () => {
            // Regression: two concurrent first resolutions of the
            // request-scoped state each built an instance and the last
            // store write won, so a read starting just after a write
            // could replace the instance the write had flagged — every
            // later read in the frame then went to the replica,
            // silently losing read-your-writes. The concurrent read
            // itself may land on either side; only the follow-up read,
            // which starts after the write settled, is asserted.
            const interleavingsThatLostTheWrite: string[] = [];

            for (const leadingOperation of ["write", "read"] as const)
            {
                for (const offsetInMicrotasks of INTERLEAVING_OFFSETS_IN_MICROTASKS)
                {
                    const followUpSide = await sideServingFollowUpReadAfterInterleaving(leadingOperation, offsetInMicrotasks);

                    if (followUpSide === "read")
                    {
                        interleavingsThatLostTheWrite.push(`${leadingOperation} first, other +${offsetInMicrotasks} microtasks`);
                    }
                }
            }

            expect(interleavingsThatLostTheWrite).toEqual([]);
        });

        test("frameless callers never see sticky — a write followed by a read outside any frame still splits", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await harness.connection.insert("frameless write");
            await harness.connection.select("frameless read");

            expect(harness.statementsOn("write")).toEqual(["frameless write"]);
            expect(harness.statementsOn("read")).toEqual(["frameless read"]);
        });

        test("an explicit read pin beats an active sticky flag", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await runInTestRequestScope(async () =>
            {
                await harness.connection.insert("the write that flags");
                await harness.connection.read.select("pinned read despite sticky");
            });

            expect(harness.statementsOn("read")).toEqual(["pinned read despite sticky"]);
        });

        test("an unpinned tagged template flags sticky even when its text only reads — the frame's later plain reads follow it to the write side", async () => {
            // Templates are never parsed, so the router must treat
            // every tagged statement as a potential write — including
            // recording it as one for sticky. The read-your-writes
            // guarantee depends on this: not flagging would let a
            // template's write go unnoticed and a later read hit a
            // lagging replica.
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await runInTestRequestScope(async () =>
            {
                await harness.connection.sql`select tagged probe`;
                await harness.connection.select("plain read after the template");
            });

            expect(harness.statementsOn("write")).toEqual([
                "select tagged probe",
                "plain read after the template",
            ]);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("db().read.sql is the full opt-out — a read-pinned template runs on the replica AND leaves sticky unflagged", async () => {
            // The pin resolves the side to read, so the flag condition
            // (write-natured AND write-routed) never holds — later
            // plain reads still reach the replica.
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await runInTestRequestScope(async () =>
            {
                await harness.connection.read.sql`select pinned tagged read`;
                await harness.connection.select("plain read after the pinned template");
            });

            expect(harness.statementsOn("read")).toEqual([
                "select pinned tagged read",
                "plain read after the pinned template",
            ]);
            expect(harness.statementsOn("write")).toEqual([]);
        });

        test("a tagged handle created in a frame but consumed after settlement routes FRAMELESS — the side is resolved at consumption", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);
            let lateHandle: PendingQuery<DatabaseRow> | null = null;

            await runInTestRequestScope(async () =>
            {
                // Created, never awaited: nothing executes and no
                // side is chosen while the frame lives.
                lateHandle = harness.connection.sql`insert late ${1}`;
            });

            // The frame has settled; consumption resolves the side NOW,
            // framelessly — it must neither throw nor try to touch the
            // dead frame's store.
            await lateHandle!;

            expect(harness.statementsOn("write")).toEqual(["insert late $1"]);

            // And nothing sticky leaked anywhere: a later framed read
            // goes straight to the replica.
            await runInTestRequestScope(async () =>
            {
                await harness.connection.select("framed read after late consumption");
            });

            expect(harness.statementsOn("read")).toEqual(["framed read after late consumption"]);
        });
    });

    describe("a job's attempt across the assembled stack", () => {
        test("every read verb in a job's attempt runs on the primary, though the attempt has written nothing", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await runInJobAttempt(async () =>
            {
                await harness.connection.select("select rows in a job");
                await harness.connection.selectOne("select one row in a job");
                await harness.connection.scalar("select one value in a job");
            });

            expect(harness.statementsOn("write")).toEqual([
                "select rows in a job",
                "select one row in a job",
                "select one value in a job",
            ]);
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("a read through the read pin in a job's attempt still runs on the replica", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await runInJobAttempt(async () =>
            {
                await harness.connection.read.select("pinned read in a job");
            });

            expect(harness.statementsOn("read")).toEqual(["pinned read in a job"]);
            expect(harness.statementsOn("write")).toEqual([]);
        });

        test("a read-only transaction a job's attempt opens begins on the primary, through the callback API and a manual handle alike", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await runInJobAttempt(async () =>
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    await transaction.select("read inside the callback transaction");
                }, { readOnly: true });

                const handle = await harness.connection.beginTransaction({ readOnly: true });

                await handle.select("read inside the manual transaction");
                await handle.commit();
            });

            const writeSideTexts = harness.statementsOn("write");

            expect(writeSideTexts).toContain("read inside the callback transaction");
            expect(writeSideTexts).toContain("read inside the manual transaction");
            expect(harness.statementsOn("read")).toEqual([]);
        });

        test("with sticky: false a job's reads run on the replica, as everyone's do", async () => {
            const harness = buildRoutingHarness(NON_STICKY_SPLIT_ENTRY_CONFIG);

            await runInJobAttempt(async () =>
            {
                await harness.connection.select("read in a job on a non-sticky entry");
            });

            expect(harness.statementsOn("read")).toEqual(["read in a job on a non-sticky entry"]);
            expect(harness.statementsOn("write")).toEqual([]);
        });

        test("the same read in a request that has written nothing runs on the replica: the job's channel is what moves it", async () => {
            const harness = buildRoutingHarness(SPLIT_ENTRY_CONFIG);

            await runInTestRequestScope(async () =>
            {
                await harness.connection.select("read in a request");
            });

            expect(harness.statementsOn("read")).toEqual(["read in a request"]);
        });
    });
});
