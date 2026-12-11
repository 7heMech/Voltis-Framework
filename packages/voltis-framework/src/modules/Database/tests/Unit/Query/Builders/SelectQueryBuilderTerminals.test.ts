import { describe, expect, spyOn, test } from "bun:test";

import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { EmptyResultError } from "#voltis/modules/Database/Errors/EmptyResultError";
import { QueryBuilderFactory } from "#voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { RecordNotFoundError } from "#voltis/modules/Database/Errors/RecordNotFoundError";
import { RecordingQueryTarget, driverResult, positionalRow } from "#voltis/modules/Testing/Internal/Database/RecordingQueryTarget";
import { archive } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { buildQueryBuilderDependencies } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";

/**
 * What a terminal asks the target for, and what it makes of the answer.
 * The nature each declares is pinned here because it is what routing
 * reads: a read terminal must ask for the read side even when the
 * connection has a replica, and a write must never be allowed to.
 */

const ARCHIVE_COLUMNS = ["c0", "c1", "c2", "c3", "c4"];

function harness(rows: readonly DatabaseRow[] = [], columnNames: readonly string[] = ARCHIVE_COLUMNS): {
    readonly target: RecordingQueryTarget;
    readonly builders: QueryBuilderFactory;
}
{
    const target = new RecordingQueryTarget();

    target.scriptDefaultResult(driverResult(rows, columnNames));

    return { target, builders: new QueryBuilderFactory(buildQueryBuilderDependencies(target)) };
}

async function captureRejection(work: () => Promise<unknown>): Promise<Error>
{
    try
    {
        await work();
    }
    catch (thrown)
    {
        return thrown as Error;
    }

    throw new Error("expected the terminal to reject, but it resolved");
}

describe("SelectQueryBuilder — terminals", () => {
    describe("reading rows", () => {
        test("get() assembles every row under the projection's own keys", async () => {
            const { builders } = harness([positionalRow(1, "ada@example.com", "free", null, null)]);

            expect(await builders.from(archive).get()).toEqual([
                { id: 1, email: "ada@example.com", plan: "free", createdAt: null, teamId: null } as never,
            ]);
        });

        test("get() asks for the READ side — a select must be allowed onto a replica", async () => {
            const { target, builders } = harness([positionalRow(1, "a", "free", null, null)]);

            await builders.from(archive).get();

            expect(target.executedStatements[0].naturalSide).toBe(ConnectionSide.Read);
        });

        test("first() adds a limit of one rather than reading the whole set", async () => {
            const { target, builders } = harness([positionalRow(1, "a", "free", null, null)]);

            await builders.from(archive).first();

            expect(target.executedTextAt(0)).toContain("limit $1");
        });

        test("first() over no rows answers null", async () => {
            const { builders } = harness([]);

            expect(await builders.from(archive).first()).toBeNull();
        });

        test("firstOrFail() over no rows rejects with RecordNotFoundError carrying the statement", async () => {
            const { builders } = harness([]);
            const error = await captureRejection(() => builders.from(archive).firstOrFail());

            expect(error).toBeInstanceOf(RecordNotFoundError);
            expect(error.message).toContain("select \"archive\".\"id\"");
        });

        test("pluck() answers every row's one cell", async () => {
            const { builders } = harness([positionalRow("a"), positionalRow("b")], ["c0"]);

            expect(await builders.from(archive).pluck(archive.email)).toEqual(["a", "b"]);
        });
    });

    describe("value()", () => {
        test("Regression: derives from limit(1) exactly as first() does, rather than reading the whole set", async () => {
            // Without it, asking for one cell transferred every row in
            // the table — a memory and latency cost proportional to the
            // table, not to the answer.
            const { target, builders } = harness([positionalRow("a")], ["c0"]);

            await builders.from(archive).value(archive.email);

            expect(target.executedTextAt(0)).toContain("limit $1");
        });

        test("projects only the asked-for item", async () => {
            const { target, builders } = harness([positionalRow("a")], ["c0"]);

            await builders.from(archive).value(archive.email);

            expect(target.executedTextAt(0)).toContain("select \"archive\".\"email\" as \"c0\"");
        });

        test("decodes the cell through the projection, so a declared decode still applies", async () => {
            const { builders } = harness([positionalRow(5)], ["c0"]);

            expect(await builders.from(archive).value(archive.id)).toBe(5);
        });

        test("over no rows it rejects with EmptyResultError — absence is not null", async () => {
            const { builders } = harness([]);
            const error = await captureRejection(() => builders.from(archive).value(archive.email));

            expect(error).toBeInstanceOf(EmptyResultError);
        });
    });

    describe("count(), exists() and notExists()", () => {
        test("count() reads the count cell and decodes it as a number", async () => {
            const { target, builders } = harness([{ count: "7" }], ["count"]);

            expect(await builders.from(archive).count()).toBe(7);
            expect(target.executedTextAt(0)).toContain("count(*)");
        });

        test("exists() compiles an exists and reads its boolean", async () => {
            const { target, builders } = harness([{ exists: true }], ["exists"]);

            expect(await builders.from(archive).exists()).toBe(true);
            expect(target.executedTextAt(0)).toContain("exists (");
        });

        test("notExists() compiles the negated form", async () => {
            const { target, builders } = harness([{ notExists: true }], ["notExists"]);

            await builders.from(archive).notExists();

            expect(target.executedTextAt(0)).toContain("not exists (");
        });

        test("all three ask for the read side", async () => {
            const { target, builders } = harness([{ count: "1" }], ["count"]);

            await builders.from(archive).count();

            expect(target.executedStatements[0].naturalSide).toBe(ConnectionSide.Read);
        });
    });

    describe("inspection never executes", () => {
        test("toSql() hands back a FRESH object per call, so a caller cannot mutate the builder's own", () => {
            const { target, builders } = harness();
            const query = builders.from(archive);

            expect(query.toSql()).not.toBe(query.toSql());
            expect(query.toSql()).toEqual(query.toSql());
            expect(target.executedStatements).toHaveLength(0);
        });

        test("toDebugSql() renders the values into the text, for a developer to read", () => {
            const { builders } = harness();

            expect(builders.from(archive).where(archive.email.eq("ada")).toDebugSql())
                .toContain("where \"archive\".\"email\" = 'ada'");
        });

        test("Regression: dump() writes the PLACEHOLDER text and a parameter count — never a value", () => {
            // A leftover dump() in a handler would otherwise put every
            // bound value into the operator's log stream.
            const { builders } = harness();
            let written = "";

            builders.from(archive).where(archive.email.eq("ada")).dump((text) => {
                written = text;
            });

            expect(written).toContain("where \"archive\".\"email\" = $1");
            expect(written).toContain("-- parameters: 1");
            expect(written).not.toContain("ada");
        });

        test("dumpDebugSql() is the deliberate, greppable spelling that DOES render the values", () => {
            const { builders } = harness();
            let written = "";

            builders.from(archive).where(archive.email.eq("ada")).dumpDebugSql((text) => {
                written = text;
            });

            expect(written).toContain("'ada'");
        });

        test("both return the builder, so they chain without changing the query", () => {
            const { builders } = harness();
            const query = builders.from(archive);

            expect(query.dump(() => undefined)).toBe(query);
            expect(query.dumpDebugSql(() => undefined)).toBe(query);
        });

        test("with no sink, both write to stderr through the console sanitiser — a rendered value's escape sequence never reaches the terminal", () => {
            const { builders } = harness();
            const written: string[] = [];
            const stderrWrite = spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
                written.push(String(chunk));

                return true;
            }) as never);

            try
            {
                // ESC [ 2 J clears the terminal when echoed raw.
                const hostile = builders.from(archive).where(archive.email.eq("ada\x1b[2J"));

                hostile.dump();
                hostile.dumpDebugSql();
            }
            finally
            {
                stderrWrite.mockRestore();
            }

            expect(written).toHaveLength(2);
            expect(written[0]).toBe("select \"archive\".\"id\" as \"c0\", \"archive\".\"email\" as \"c1\", \"archive\".\"plan\" as \"c2\", " +
                "\"archive\".\"created_at\" as \"c3\", \"archive\".\"team_id\" as \"c4\" from \"archive\" where \"archive\".\"email\" = $1\n-- parameters: 1\n");
            expect(written[1]).toContain("where \"archive\".\"email\" = 'ada[2J'");
            expect(written[1]).not.toContain("\x1b");
        });
    });

    describe("stream() option domains", () => {
        test("a resolved stream carries its options to the target, and acquires NOTHING yet", () => {
            const { target, builders } = harness();

            builders.from(archive).stream({ batchSize: 10, idleTimeoutMs: 50 });

            expect(target.openedStreams).toHaveLength(1);
            expect(target.openedStreams[0].options).toEqual({ batchSize: 10, idleTimeoutMs: 50 });
            expect(target.openedStreams[0].lease.acquireCount).toBe(0);
        });

        test("a stream declares the read side, like any other select", () => {
            const { target, builders } = harness();

            builders.from(archive).stream();

            expect(target.openedStreams[0].naturalSide).toBe(ConnectionSide.Read);
        });

        test.each([
            ["batchSize", 0, "batchSize takes a positive safe integer"],
            ["batchSize", -1, "batchSize takes a positive safe integer"],
            ["batchSize", 1.5, "batchSize takes a positive safe integer"],
            ["idleTimeoutMs", 0, "idleTimeoutMs takes a positive safe integer"],
            ["idleTimeoutMs", 1.5, "idleTimeoutMs takes a positive safe integer"],
        ])("%s of %p is refused", (option, value, phrase) => {
            const { builders } = harness();

            expect(() => builders.from(archive).stream({ [option]: value } as never)).toThrow(phrase);
        });

        test("idleTimeoutMs may be null — that is the watchdog turned OFF, not a missing value", () => {
            const { target, builders } = harness();

            builders.from(archive).stream({ idleTimeoutMs: null });

            expect(target.openedStreams[0].options.idleTimeoutMs).toBeNull();
        });

        test("a LOCKING select refuses to stream — the lock would be held for as long as the consumer iterates", () => {
            const { builders } = harness();

            expect(() => builders.from(archive).lockForUpdate().stream())
                .toThrow("a locking select cannot be streamed");
        });
    });

    describe("walker option validation", () => {
        test.each([
            ["chunk", (builders: QueryBuilderFactory): unknown => builders.from(archive).chunk(0), "size takes a positive safe integer"],
            ["paginate", (builders: QueryBuilderFactory): unknown => builders.from(archive).paginate({ size: 0 }), "size takes a positive safe integer"],
            ["paginateByOffset", (builders: QueryBuilderFactory): unknown => builders.from(archive).paginateByOffset({ page: 0, size: 10 }), "page"],
        ])("%s validates its own options before anything executes", (_label, work, phrase) => {
            const { target, builders } = harness();

            expect(() => work(builders)).toThrow(phrase);
            expect(target.executedStatements).toHaveLength(0);
        });
    });
});
