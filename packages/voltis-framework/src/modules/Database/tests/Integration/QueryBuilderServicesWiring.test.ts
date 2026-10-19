import { afterEach, describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "@voltis/modules/Database/Schema/Helpers/timestamps";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import { archive, teams } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped, flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { paginationConfig } from "@voltis/modules/Testing/Internal/Pagination/PaginationFixtureDefaults";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

/**
 * What the connection's builder services are wired FROM. Each setting
 * below is read once, at connection construction, and every builder
 * on that connection inherits it — so these cases prove the wiring
 * rather than the behaviour behind it, which each component's own
 * suite owns.
 *
 * The splicer is the one that would fail silently: the tagged
 * compiler and the query grammar share ONE, which is what makes a
 * builder spliced into a template renumber its binds into the
 * template's own sequence instead of starting again at `$1`.
 */

ensureTestLoggerBootstrapped();

const ARCHIVE_ID_FRAGMENT = "\"archive\".\"id\" as \"c0\"";

type WiringHarness = {
    readonly connection: DatabaseConnection;
    readonly connections: FakeDriverConnection[];
    executedTexts(): readonly string[];
};

function buildHarness(
    treePatch: Partial<DatabaseConfigShape> = {},
    encryptionManager: EncryptionManager | null = null,
    paginationSettings: PaginationSettings = makePaginationSettings()
): WiringHarness
{
    const connections: FakeDriverConnection[] = [];

    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 0, columnNames: [] });
            // `c1` is the hidden keyset cell a page's own projection
            // adds; a plain select simply ignores the extra column.
            fakeConnection.scriptResultFor(ARCHIVE_ID_FRAGMENT, {
                rows: [{ c0: 1, c1: 1 }, { c0: 2, c1: 2 }],
                affectedCount: 2,
                columnNames: ["c0", "c1"],
            });

            connections.push(fakeConnection);
        },
    });

    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    if (encryptionManager !== null)
    {
        container.registerFrameworkSingleton(EncryptionManager as never, encryptionManager as never, "EncryptionManager");
    }

    const manager = new DatabaseManager(
        {
            default: "primary",
            bootCheck: "off",
            connections: {
                primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
            },
            ...treePatch,
        },
        container,
        "shop",
        driver,
        paginationSettings
    );

    return {
        connection: manager.connection(),
        connections,
        executedTexts: (): readonly string[] =>
            connections.flatMap((fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text)),
    };
}

describe("what a connection's builder services are wired from", () => {
    describe("one splicer, shared by the tagged compiler and the grammar", () => {
        test("a builder spliced into a template continues the template's OWN bind numbering", () => {
            // Two walks would restart at $1 and hand the driver a
            // statement whose placeholders and parameters disagree.
            const harness = buildHarness();
            const inner = harness.connection.from(archive).select(archive.id).where(archive.id.eq(7));
            const statement = harness.connection.sql`select * from (${inner}) as inner_rows where "extra" = ${9}`.toStatement();

            expect(statement.parameters).toEqual([7, 9]);
            expect(statement.text).toContain("$1");
            expect(statement.text).toContain("$2");
        });

        test("splicing the same builder twice contributes its binds twice, in order", () => {
            const harness = buildHarness();
            const inner = harness.connection.from(archive).select(archive.id).where(archive.id.eq(7));
            const statement = harness.connection.sql`select ${inner} union all select ${inner}`.toStatement();

            expect(statement.parameters).toEqual([7, 7]);
        });
    });

    describe("database.annotations", () => {
        test("enabled, every builder statement carries the comment — the transaction's own control statements included", async () => {
            const harness = buildHarness({ annotations: { enabled: true } });

            await harness.connection.transaction(async (): Promise<void> => {
                await harness.connection.from(archive).select(archive.id).get();
                await harness.connection.insert(teams).values({ name: "core" }).execute();
            });

            expect(harness.executedTexts()).toHaveLength(4);

            for (const text of harness.executedTexts())
            {
                expect(text).toContain("application='shop'");
            }
        });

        test("omitted, the statement reaches the driver byte-identical to what the builder compiled", async () => {
            const harness = buildHarness();
            const select = harness.connection.from(archive).select(archive.id);

            await select.get();

            expect(harness.executedTexts()[0]).toBe(select.toSql().text);
        });
    });

    describe("pagination.cursor — the protection the manager's settings carry into every codec", () => {
        test("the shipped default protects a cursor — its payload is not readable", async () => {
            const harness = buildHarness({}, makeEncryptionManager(), PaginationSettings.fromConfig(paginationConfig));
            const page = await harness.connection.from(archive).select(archive.id).paginate({ size: 1 });

            expect(page.hasNext).toBe(true);
            expect(page.nextCursor).not.toBeNull();
            expect(Buffer.from(page.nextCursor as string, "base64url").toString("utf8")).not.toContain("fingerprint");
        });

        test("configured plain, the same cursor is base64url of its own JSON — the setting reaches the codec", async () => {
            const harness = buildHarness({}, null, makePaginationSettings({ cursor: CursorProtection.Plain }));
            const page = await harness.connection.from(archive).select(archive.id).paginate({ size: 1 });

            expect(Buffer.from(page.nextCursor as string, "base64url").toString("utf8")).toContain("\"fingerprint\"");
        });
    });

    describe("pagination.defaultSize, pagination.maxSize and pagination.maxLinkWindow — what the manager's settings carry into every connection's request reader", () => {
        test("a numbered page's urlRange() is bounded by the settings' maxLinkWindow — the reader the connection paginates with was built over the manager's settings", async () => {
            const harness = buildHarness({}, null, makePaginationSettings({ maxLinkWindow: 3 }));
            const page = await harness.connection.from(archive).select(archive.id).paginateByOffset(testRequest(new Request("https://voltis.test/archive")));

            expect(page.urlRange(1, 3)).toHaveLength(3);
            expect(() => page.urlRange(1, 4)).toThrow("past the 3 that maxLinkWindow allows");
        });

        test("a request naming no size gets the settings' defaultSize — the reader the connection paginates with was built over the manager's settings", async () => {
            const harness = buildHarness({}, null, makePaginationSettings({ defaultSize: 7, maxSize: 9 }));
            const page = await harness.connection.from(archive).select(archive.id).paginate(testRequest(new Request("https://voltis.test/archive")));

            expect(page.size).toBe(7);
            // The over-fetch limit bind is one more than the page size.
            expect(harness.connections[0]?.executedStatements[0]?.parameters.at(-1)).toBe(8);
        });

        test("a request naming a size above the settings' maxSize is the 422 that names that ceiling", async () => {
            const harness = buildHarness({}, null, makePaginationSettings({ defaultSize: 7, maxSize: 9 }));

            let failure: unknown = null;

            try
            {
                await harness.connection.from(archive).select(archive.id).paginate(testRequest(new Request("https://voltis.test/archive?size=10")));
            }
            catch (thrown)
            {
                failure = thrown;
            }

            expect(failure).toBeInstanceOf(ValidationException);
            expect((failure as ValidationException).errors["size"]).toContain("Must be between 1 and 9.");
            expect(harness.executedTexts()).toHaveLength(0);
        });
    });

    describe("database.logging.slowQueryMs", () => {
        test("reaches the stream's own slow report", async () => {
            const installed = installCapturingLogger();
            const capturedLogs: CapturingTransport = installed.transport;

            getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

            try
            {
                const harness = buildHarness({ logging: { slowQueryMs: 0 } });
                const stream = harness.connection.from(archive).select(archive.id).stream({ batchSize: 1 });

                await stream.next();
                await Bun.sleep(5);
                await stream.close();
                await flushTestLogger();

                expect(capturedLogs.records().some((record) => record.message.includes("Slow stream on 'primary'"))).toBe(true);
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("the debug renderer", () => {
        test("dump() writes the placeholder text and a parameter count; dumpDebugSql() renders the values", () => {
            const harness = buildHarness();
            const written: string[] = [];

            harness.connection.from(archive)
                .where(archive.email.eq("ada@example.com"))
                .dump((text) => written.push(text))
                .dumpDebugSql((text) => written.push(text));

            expect(written[0]).toContain("$1");
            expect(written[0]).toContain("-- parameters: 1");
            expect(written[0]).not.toContain("ada@example.com");
            expect(written[1]).toContain("'ada@example.com'");
        });
    });

    describe("the statement clock", () => {
        const stampedNotes = table("stamped_notes", { id: idPrimaryKey(), body: text(), ...timestamps() }, { timestamps: true });
        const STAMP_TIME = Instant.fromIso("2026-10-19T12:00:00Z");

        afterEach(() =>
        {
            resetBoundClock();
        });

        test("is the framework clock, so the clock an app binds is the time a builder write stamps", () => {
            Clock.bind(new FrozenClock(STAMP_TIME));

            const update = buildHarness().connection.update(stampedNotes).set({ body: "edited" }).where(stampedNotes.id.eq(1));

            expect(update.toSql().parameters).toEqual(["edited", STAMP_TIME, 1]);
        });

        test("stamps a write in a select's with clause when the select is spliced into a template", () => {
            Clock.bind(new FrozenClock(STAMP_TIME));

            const harness = buildHarness();
            const moved = harness.connection.update(stampedNotes).set({ body: "edited" }).where(stampedNotes.id.eq(1)).returning(stampedNotes.id).as("moved");
            const select = harness.connection.with(moved).from(archive).select(archive.id);
            const statement = harness.connection.sql`${select} limit ${5}`.toStatement();

            expect(statement.text).toContain('"updated_at" = $2');
            expect(statement.parameters).toEqual(["edited", STAMP_TIME, 1, 5]);
        });
    });
});
