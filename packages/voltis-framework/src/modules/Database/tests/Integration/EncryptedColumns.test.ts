import { describe, expect, test } from "bun:test";

import { ColumnDecryptionError } from "@voltis/modules/Database/Errors/ColumnDecryptionError";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { teams, tenantUsers, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

/**
 * An encrypted column's two crossings, through the whole wired stack.
 *
 * OUT, the statement is inspectable as WRITTEN and never sent as
 * written: `toSql()` shows the plaintext bind and marks its position,
 * and the execution boundary replaces that position with a token
 * before any driver sees it. IN, the assembler decrypts every
 * projected cell whose entry carries cipher facts, so no read shape
 * can hand back a token.
 *
 * A purpose per column is what makes the tokens non-interchangeable:
 * one lifted from another column, or from the same column of another
 * SCHEMA, does not decrypt, and the failure names the column PATH and
 * never the cell — neither ciphertext nor plaintext may reach a
 * message.
 */

ensureTestLoggerBootstrapped();

const JOURNAL_PURPOSE = "database.column:users.journal";
const TENANT_JOURNAL_PURPOSE = "database.column:tenant_a.users.journal";
const PROFILE_PURPOSE = "users.profile";

/**
 * Every column `users` demands on insert. A case spreads it and
 * overrides the one column it is about, so the encrypted value stays
 * the only interesting thing in the payload.
 */
const REQUIRED_USER_VALUES = {
    email: "ada@example.com",
    balance: "10.00",
    createdAt: now(),
    meta: { age: 41, tags: ["a"] },
    tags: ["a"],
    externalId: "0f1e2d3c-4b5a-6978-8765-4321fedcba09",
    // An int8 without a declared decode travels as text, both ways.
    bigCount: "1",
    bigCountNumber: 1,
    active: true,
};

const SINGLE_ENTRY_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
    },
};

type EncryptedHarness = {
    readonly connection: DatabaseConnection;
    readonly connections: FakeDriverConnection[];
    /** Scripts the next statement matching the fragment with one row. */
    scriptRow(textFragment: string, row: DatabaseRow, columnNames: readonly string[]): void;
    executedTexts(): readonly string[];
    boundParameters(): readonly unknown[][];
};

function buildHarness(encryptionManager: EncryptionManager | null): EncryptedHarness
{
    const connections: FakeDriverConnection[] = [];
    const scripts: { fragment: string; row: DatabaseRow; columnNames: readonly string[] }[] = [];

    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 0, columnNames: [] });

            for (const script of scripts)
            {
                fakeConnection.scriptResultFor(script.fragment, {
                    rows: [script.row],
                    affectedCount: 1,
                    columnNames: script.columnNames,
                });
            }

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

    const manager = new DatabaseManager(SINGLE_ENTRY_CONFIG, container, "fallback-app", driver, makePaginationSettings());

    return {
        connection: manager.connection(),
        connections,
        scriptRow: (textFragment, row, columnNames): void =>
        {
            scripts.push({ fragment: textFragment, row, columnNames });

            for (const fakeConnection of connections)
            {
                fakeConnection.scriptResultFor(textFragment, { rows: [row], affectedCount: 1, columnNames });
            }
        },
        executedTexts: (): readonly string[] =>
            connections.flatMap((fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text)),
        boundParameters: (): readonly unknown[][] =>
            connections.flatMap((fakeConnection) => fakeConnection.executedStatements.map((statement) => [...statement.parameters])),
    };
}

async function mintToken(encryptionManager: EncryptionManager, purpose: string, plaintext: string): Promise<string>
{
    return await encryptionManager.forPurpose(purpose).encrypt(plaintext);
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

    throw new Error("expected the call to reject, but it resolved");
}

describe("encrypted columns through the wired connection", () => {
    describe("writing", () => {
        test("the compiled statement shows the PLAINTEXT and marks its position — a builder stays inspectable as written", () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);
            const compiled = harness.connection.insert(users).values({ ...REQUIRED_USER_VALUES, journal: "the entry" }).toSql();
            const [mark] = compiled.encryptedParameters ?? [];

            expect(compiled.parameters).toContain("the entry");
            expect(mark.encryption).toEqual({ purpose: JOURNAL_PURPOSE, plaintextKind: "text" });
            expect(compiled.parameters[mark.index - 1]).toBe("the entry");
            // The debug rendering inlines the same plaintext — inspection
            // shows what was bound, and encryption happens only at the
            // execution boundary.
            expect(harness.connection.insert(users).values({ ...REQUIRED_USER_VALUES, journal: "the entry" }).toDebugSql()).toContain("'the entry'");
        });

        test("what reaches the driver is a TOKEN, and the plaintext is nowhere in the statement", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);
            const insert = harness.connection.insert(users).values({ ...REQUIRED_USER_VALUES, journal: "the entry" });
            const markedIndex = (insert.toSql().encryptedParameters ?? [])[0].index;

            await insert.execute();

            const [parameters] = harness.boundParameters();

            expect(parameters).not.toContain("the entry");
            expect(await encryptionManager.forPurpose(JOURNAL_PURPOSE).decrypt(parameters[markedIndex - 1] as string))
                .toBe("the entry");
            expect(harness.executedTexts()[0]).not.toContain("the entry");
        });

        test("set() encrypts the same way, and a null assignment stays SQL NULL", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            await harness.connection.update(users).set({ journal: "rewritten" }).where(users.id.eq(1)).execute();
            await harness.connection.update(users).set({ journal: null }).where(users.id.eq(1)).execute();

            const [firstWrite, secondWrite] = harness.boundParameters();

            expect(await encryptionManager.forPurpose(JOURNAL_PURPOSE).decrypt(firstWrite[0] as string)).toBe("rewritten");
            expect(secondWrite[0]).toBeNull();
        });

        test("an upsert arm that copies from excluded() writes no plaintext of its own", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            const upsert = harness.connection.insert(users)
                .values({ ...REQUIRED_USER_VALUES, journal: "the entry" })
                .onConflict(users.email)
                .doUpdateFromExcluded();
            const markedIndex = (upsert.toSql().encryptedParameters ?? [])[0].index;

            await upsert.execute();

            const [parameters] = harness.boundParameters();

            expect(await encryptionManager.forPurpose(JOURNAL_PURPOSE).decrypt(parameters[markedIndex - 1] as string))
                .toBe("the entry");
            expect(harness.executedTexts()[0]).toContain("excluded");
        });

        test("a JSON-kind encrypted column carries its document through one encode", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            const insert = harness.connection.insert(users).values({ ...REQUIRED_USER_VALUES, profile: { bio: "hello" } });
            const markedIndex = (insert.toSql().encryptedParameters ?? [])[0].index;

            await insert.execute();

            const [parameters] = harness.boundParameters();
            const plaintext = await encryptionManager.forPurpose(PROFILE_PURPOSE).decrypt(parameters[markedIndex - 1] as string);

            expect(JSON.parse(plaintext)).toEqual({ bio: "hello" });
        });
    });

    describe("reading", () => {
        test.each([
            [
                "get()",
                async (connection: DatabaseConnection): Promise<unknown> =>
                    (await connection.from(users).select(users.journal).get()).at(0),
            ],
            [
                "first()",
                async (connection: DatabaseConnection): Promise<unknown> =>
                    await connection.from(users).select(users.journal).first(),
            ],
        ])("%s hands back the plaintext, never the token", async (_label, read) => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow(
                "\"users\".\"journal\" as \"c0\"",
                { c0: await mintToken(encryptionManager, JOURNAL_PURPOSE, "the entry") },
                ["c0"]
            );

            expect(await read(harness.connection)).toEqual({ journal: "the entry" });
        });

        test("value() decrypts the one cell it reads", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow(
                "\"users\".\"journal\" as \"c0\"",
                { c0: await mintToken(encryptionManager, JOURNAL_PURPOSE, "the entry") },
                ["c0"]
            );

            expect(await harness.connection.from(users).value(users.journal)).toBe("the entry");
        });

        test("a nested join shape decrypts the cell at its own path", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow(
                "\"users\".\"journal\"",
                {
                    c0: await mintToken(encryptionManager, JOURNAL_PURPOSE, "the entry"),
                    c1: "core",
                },
                ["c0", "c1"]
            );

            const rows = await harness.connection
                .from(users)
                .innerJoin(teams, users.teamId.eq(teams.id as never))
                .select(users.journal, teams.name)
                .get();

            expect(rows.at(0)).toEqual({ journal: "the entry", name: "core" } as never);
        });

        test("a NULL cell stays null — an absent value was never encrypted", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow("\"users\".\"journal\" as \"c0\"", { c0: null }, ["c0"]);

            expect(await harness.connection.from(users).select(users.journal).first()).toEqual({ journal: null });
        });

        test("a JSON-kind column is parsed prototype-safe on the way in", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow(
                "\"users\".\"profile\" as \"c0\"",
                { c0: await mintToken(encryptionManager, PROFILE_PURPOSE, "{\"bio\":\"hello\",\"__proto__\":{\"polluted\":true}}") },
                ["c0"]
            );

            const row = await harness.connection.from(users).select(users.profile).first();

            expect(row).toEqual({ profile: { bio: "hello" } } as never);
            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
        });
    });

    describe("a token is bound to its own column, and to its own schema", () => {
        test("a token minted for ANOTHER column does not decrypt, and the failure names the column path", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow(
                "\"users\".\"journal\" as \"c0\"",
                { c0: await mintToken(encryptionManager, "database.column:teams.journal", "someone else's") },
                ["c0"]
            );

            const rejection = await captureRejection(() => harness.connection.from(users).select(users.journal).get());

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
            expect((rejection as Error).message).toContain("journal");
            expect((rejection as Error).message).not.toContain("someone else's");
            expect((rejection as ColumnDecryptionError).cause).toBeDefined();
        });

        test("a table under a SCHEMA derives a schema-qualified purpose, so a token cannot cross tenants", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            // A column reference qualifies by TABLE; the schema shows
            // up in the from clause, which is why the two tables' own
            // purposes are the only thing keeping their tokens apart.
            harness.scriptRow(
                "\"users\".\"journal\" as \"c0\"",
                { c0: await mintToken(encryptionManager, TENANT_JOURNAL_PURPOSE, "tenant a's entry") },
                ["c0"]
            );

            expect(await harness.connection.from(tenantUsers).select(tenantUsers.journal).first())
                .toEqual({ journal: "tenant a's entry" });
        });

        test("the unqualified table's own token does NOT read as the schema-qualified one", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow(
                "\"users\".\"journal\" as \"c0\"",
                { c0: await mintToken(encryptionManager, JOURNAL_PURPOSE, "the public entry") },
                ["c0"]
            );

            expect(await captureRejection(() => harness.connection.from(tenantUsers).select(tenantUsers.journal).first()))
                .toBeInstanceOf(ColumnDecryptionError);
        });

        test("a tampered token is refused with no ciphertext in the message", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);
            const token = await mintToken(encryptionManager, JOURNAL_PURPOSE, "the entry");
            const tampered = `${token.slice(0, -2)}${token.slice(-2) === "AA" ? "BB" : "AA"}`;

            harness.scriptRow("\"users\".\"journal\" as \"c0\"", { c0: tampered }, ["c0"]);

            const rejection = await captureRejection(() => harness.connection.from(users).select(users.journal).first());

            expect(rejection).toBeInstanceOf(ColumnDecryptionError);
            expect((rejection as Error).message).not.toContain(tampered);
        });

        test("a token minted before a key rotation still reads under a manager carrying the old key", async () => {
            const previousKey = `base64:${Buffer.alloc(32, 0x11).toString("base64")}`;
            const currentKey = `base64:${Buffer.alloc(32, 0x22).toString("base64")}`;
            const beforeRotation = makeEncryptionManager({ appKey: previousKey });
            const harness = buildHarness(makeEncryptionManager({ appKey: currentKey, previousKeys: [previousKey] }));

            harness.scriptRow(
                "\"users\".\"journal\" as \"c0\"",
                { c0: await mintToken(beforeRotation, JOURNAL_PURPOSE, "written before the rotation") },
                ["c0"]
            );

            expect(await harness.connection.from(users).select(users.journal).first())
                .toEqual({ journal: "written before the rotation" });
        });
    });

    describe("without the Encryption module wired", () => {
        test("a plain query runs untouched — only encrypted values need the module", async () => {
            const harness = buildHarness(null);

            await harness.connection.from(teams).get();

            expect(harness.executedTexts()).toHaveLength(1);
        });

        test("an encrypted WRITE fails before anything reaches the driver", async () => {
            const harness = buildHarness(null);

            await captureRejection(
                () => harness.connection.insert(users).values({ ...REQUIRED_USER_VALUES, journal: "the entry" }).execute()
            );

            expect(harness.executedTexts()).toEqual([]);
        });

        test("an encrypted READ fails loud rather than handing back the token", async () => {
            const harness = buildHarness(null);

            harness.scriptRow("\"users\".\"journal\" as \"c0\"", { c0: "a token nobody can read" }, ["c0"]);

            const rejection = await captureRejection(() => harness.connection.from(users).select(users.journal).first());

            expect(rejection).toBeInstanceOf(Error);
            expect(rejection).not.toBeNull();
        });
    });

    describe("inside a transaction", () => {
        test("a write encrypts and a read decrypts on the transaction's own connection", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow(
                "\"users\".\"journal\" as \"c0\"",
                { c0: await mintToken(encryptionManager, JOURNAL_PURPOSE, "the entry") },
                ["c0"]
            );

            let markedIndex = 0;
            const readBack = await harness.connection.transaction(async (transaction) => {
                const insert = transaction.insert(users).values({ ...REQUIRED_USER_VALUES, journal: "written inside" });

                markedIndex = (insert.toSql().encryptedParameters ?? [])[0].index;
                await insert.execute();

                return await transaction.from(users).select(users.journal).first();
            });

            expect(readBack).toEqual({ journal: "the entry" });

            const insertParameters = harness.boundParameters()[1];

            expect(await encryptionManager.forPurpose(JOURNAL_PURPOSE).decrypt(insertParameters[markedIndex - 1] as string))
                .toBe("written inside");
        });

        test("a streamed read decrypts its rows too", async () => {
            const encryptionManager = makeEncryptionManager();

            const harness = buildHarness(encryptionManager);

            harness.scriptRow(
                "\"users\".\"journal\" as \"c0\"",
                { c0: await mintToken(encryptionManager, JOURNAL_PURPOSE, "the entry") },
                ["c0"]
            );

            const stream = harness.connection.from(users).select(users.journal).stream({ batchSize: 1 });
            const firstRow = await stream.next();

            expect(firstRow.value).toEqual({ journal: "the entry" });

            await stream.close();
        });
    });
});
