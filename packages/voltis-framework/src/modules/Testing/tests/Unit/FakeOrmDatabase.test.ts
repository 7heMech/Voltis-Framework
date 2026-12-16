import { afterEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { Listener } from "#voltis/modules/Application/Listener";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";

import { DecodedServerText } from "#voltis/modules/Database/Drivers/DecodedServerText";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { SerializationFailureError } from "#voltis/modules/Database/Errors/SerializationFailureError";
import { db } from "#voltis/modules/Database/Helpers/db";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import type { FakeOrmDatabaseOptions } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * The fake the ORM suites run against: it answers a select from a held
 * table with the rows the statement's first key comparison finds, up
 * to its limit — a keyset page's included — a count or an existence
 * test from the rows such a select finds, an
 * INSERT … RETURNING with the row it sent and the key it gave it, and a
 * failed fragment with the error the test chose — so a suite's
 * assertions rest on answers shaped like the database's. It also pins
 * the readers and the changes to held rows a suite scripts with.
 */

const orders = table("orders", { id: idPrimaryKey(), reference: text() });
const tags = table("tags", { id: uuid().primaryKey(), label: text() });
const labelled = table("labelled", { id: idPrimaryKey(), labels: text().array() });
const notes = table("notes", { id: idPrimaryKey(), body: text().encrypted() });
const expiring = table("expiring", { id: idPrimaryKey(), token: text(), expiresAt: timestamptz(3) });

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind(options)
        .hold("orders", [{ id: 1, reference: "R-1" }, { id: 2, reference: "R-2" }]);

    boundDatabases.push(database);

    return database;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("FakeOrmDatabase", () => {
    test("nonReadStatementsByLeadingWords() leaves out the reads and names each other statement by its first three words, its identifiers unquoted", async () => {
        const database = bindDatabase();

        await db().from(orders).where(orders.id.eq(1)).get();
        await db().transaction(async (transaction) =>
        {
            await transaction.insert(orders).values({ reference: "R-3" }).execute();
            await transaction.from(orders).where(orders.id.eq(2)).get();
        });

        expect(database.nonReadStatementsByLeadingWords()).toEqual(["begin", "insert into orders", "commit"]);
    });

    test("lostConnectionFailure() is the failure a lost connection raises, so a statement scripted with it loses the transaction around it as a real loss does", async () => {
        const database = bindDatabase();

        database.failNextStatementContaining("commit", FakeOrmDatabase.lostConnectionFailure());

        const failure = await FailureCapture.rejection(async () => await db().transaction(async () => undefined), ConnectionLostError);

        expect(failure.message).toContain("the connection dropped");
    });

    test("registerListeners reaches the engine, so a suite hears what its commits hand on", async () => {
        class OrderReportedEvent extends ApplicationEvent {}

        const heard: string[] = [];
        const database = bindDatabase({
            registerListeners: (events) => events.listen(OrderReportedEvent, () =>
            {
                heard.push("listener");
            }),
        });

        await runInTestRequestScope(async () => await database.engine.commit({ events: [new OrderReportedEvent()] }));

        expect(heard).toEqual(["listener"]);
    });

    test("a listener class resolves from the container the fake exposes, so a suite binds the listener's dependencies there", async () => {
        class OrderReportedEvent extends ApplicationEvent {}

        class ReportTrail
        {
            public readonly entries: string[] = [];
        }

        class RecordReports extends Listener
        {
            public constructor(private readonly trail: ReportTrail)
            {
                super();
            }

            public handle(_event: OrderReportedEvent): void
            {
                this.trail.entries.push("recorded");
            }
        }

        const trail = new ReportTrail();
        const database = bindDatabase({ registerListeners: (events) => events.listen(OrderReportedEvent, RecordReports) });

        database.container.bindFactory(RecordReports, () => new RecordReports(trail));

        await runInTestRequestScope(async () => await database.engine.commit({ events: [new OrderReportedEvent()] }));

        expect(trail.entries).toEqual(["recorded"]);
    });

    test("a select answers the rows its first key comparison finds — one key or a list — and every held row without one", async () => {
        bindDatabase();

        const byKey = await db().from(orders).where(orders.id.eq(2)).get();
        const byList = await db().from(orders).where(orders.id.in([2, 1])).get();
        const unconditioned = await db().from(orders).get();

        expect(byKey).toEqual([{ id: 2, reference: "R-2" }]);
        // Rows come back in the order they were held: the fake orders
        // nothing, so a suite pins ordering by the statement text.
        expect(byList.map((row) => row.id)).toEqual([1, 2]);
        expect(unconditioned).toHaveLength(2);
    });

    test("an INSERT value written now() + an interval is held and returned as the clock's time plus that interval", async () => {
        const insertedAt = Instant.fromIso("2026-11-16T12:00:00.000Z");
        const database = bindDatabase();

        Clock.bind(new FrozenClock(insertedAt));

        try
        {
            const returned = await db().insert(expiring)
                .values({ token: "t-1", expiresAt: now().plus(Duration.ofHours(1)) })
                .returning(expiring.id, expiring.expiresAt)
                .firstOrFail();

            expect(returned.expiresAt).toEqual(insertedAt.plus(Duration.ofHours(1)));
            expect(database.insertedRowsSoFar()[0]?.cells.get("expires_at")).toEqual(insertedAt.plus(Duration.ofHours(1)));
        }
        finally
        {
            resetBoundClock();
        }
    });

    test("a column projected with is null or is not null answers that test of its cell, under its alias", async () => {
        bindDatabase().hold("labelled", [{ id: 1, labels: null }]);

        const [projected] = await db().from(orders)
            .select(orders.id, sql<boolean>`${orders.reference} is not null`.as("hasReference"), sql<boolean>`${orders.reference} is null`.as("lacksReference"))
            .where(orders.id.eq(1))
            .get();
        const [unlabelled] = await db().from(labelled)
            .select(sql<boolean>`${labelled.labels} is not null`.as("hasLabels"))
            .where(labelled.id.eq(1))
            .get();

        expect(projected).toEqual({ id: 1, hasReference: true, lacksReference: false });
        expect(unlabelled).toEqual({ hasLabels: false });
    });

    test("an array held with explicit bounds is found by the server's text for it alone, as Postgres compares the bounds too", async () => {
        const boundedLabels = ["owner"];

        DecodedServerText.record(boundedLabels, "[0:0]={owner}");
        bindDatabase().hold("labelled", [{ id: 1, labels: boundedLabels }, { id: 2, labels: ["owner"] }]);

        const byText = await db().from(labelled).where(labelled.labels.eq("[0:0]={owner}" as never)).get();
        const byElements = await db().from(labelled).where(labelled.labels.eq(["owner"])).get();

        expect(byText.map((row) => row.id)).toEqual([1]);
        expect(byElements.map((row) => row.id)).toEqual([2]);
    });

    test("holdNextStatementContaining() holds the next statement it matches until released, then answers it, and holds no other", async () => {
        const database = bindDatabase();
        const hold = database.holdNextStatementContaining('"reference" =');
        const heldSelect = db().from(orders).where(orders.reference.eq("R-2")).get();

        await hold.reached;

        // A statement the hold does not match answers while the other waits.
        expect(await db().from(orders).where(orders.id.eq(1)).get()).toEqual([{ id: 1, reference: "R-1" }]);
        expect(await PromiseSettlement.settledWithin(heldSelect, 50)).toBe(false);

        hold.release();

        expect(await heldSelect).toEqual([{ id: 2, reference: "R-2" }]);
        expect(await db().from(orders).where(orders.reference.eq("R-2")).get()).toEqual([{ id: 2, reference: "R-2" }]);
    });

    test("a hold still open when the fake is released is released with it, so nothing it held waits on", async () => {
        const database = bindDatabase();
        const hold = database.holdNextStatementContaining('"reference" =');
        const heldSelect = db().from(orders).where(orders.reference.eq("R-1")).get();

        await hold.reached;
        await database.release();

        expect(await PromiseSettlement.settledWithin(heldSelect, 1_000)).toBe(true);
    });

    test("an INSERT gives each row the next generated key, or the key it sent, and holds it for a later select", async () => {
        const database = bindDatabase();

        const [generated] = await db().insert(orders).values({ reference: "R-3" }).returning().get();
        const [sent] = await db().insert(tags).values({ id: "tag-1", label: "blue" }).returning().get();

        expect(generated).toEqual({ id: 101, reference: "R-3" });
        expect(sent).toEqual({ id: "tag-1", label: "blue" });
        expect(database.insertedRowsSoFar().map((inserted) => [inserted.tableName, inserted.key])).toEqual([["orders", 101], ["tags", "tag-1"]]);
        expect(await db().from(orders).where(orders.id.eq(101)).get()).toEqual([{ id: 101, reference: "R-3" }]);
    });

    test("a statement containing a failed fragment rejects with the chosen error, and others still answer", async () => {
        const database = bindDatabase();
        const refusal = new Error("the scripted failure");

        database.failStatementsContaining('insert into "orders"', refusal);

        const failure = await db().insert(orders).values({ reference: "R-4" }).returning().get().then(() => null, (error: unknown) => error);

        expect(failure).toBe(refusal);
        expect(await db().from(orders).where(orders.id.eq(1)).get()).toEqual([{ id: 1, reference: "R-1" }]);
    });

    test("a failure set for the next statement alone is spent by it, and the same statement answers after", async () => {
        const database = bindDatabase();
        const refusal = new Error("the one scripted failure");

        database.failNextStatementContaining('from "orders"', refusal);

        const failure = await db().from(orders).get().then(() => null, (error: unknown) => error);

        expect(failure).toBe(refusal);
        expect(await db().from(orders).get()).toHaveLength(2);
    });

    test("a select keeps the rows its limit allows, and a keyset page the rows past its bound value", async () => {
        const database = bindDatabase();

        database.hold("orders", [{ id: 3, reference: "R-3" }]);

        const firstPage = await db().from(orders).orderBy(orders.id.asc()).limit(2).get();
        const nextPage = await db().from(orders).where(orders.id.gt(2)).limit(2).get();

        expect(firstPage.map((row) => row.id)).toEqual([1, 2]);
        expect(nextPage.map((row) => row.id)).toEqual([3]);
    });

    test("a count answers how many held rows its first key comparison finds, as the text Postgres sends an int8 as, and a count over a limited statement keeps to the limit", async () => {
        const database = bindDatabase();

        database.hold("orders", [{ id: 3, reference: "R-3" }]);

        const everyRow = await db().from(orders).count();
        const byKey = await db().from(orders).where(orders.id.eq(2)).count();
        const byList = await db().from(orders).where(orders.id.in([1, 3, 9])).count();
        const byMissingKey = await db().from(orders).where(orders.id.eq(9)).count();
        // A limit changes what one row of the count is, so the builder
        // counts the limited statement wrapped as a subquery.
        const limited = await db().from(orders).limit(2).count();
        const sentTexts = database.statements().map((statement) => statement.text);

        expect([everyRow, byKey, byList, byMissingKey, limited]).toEqual([3, 1, 2, 0, 2]);
        expect(sentTexts.filter((statementText) => statementText.startsWith('select count(*) as "c0" from (select '))).toHaveLength(1);
        expect(await db().from(tags).count()).toBe(0);
        // Read raw, the cell is what the driver hands back for an int8.
        expect(await db().select('select count(*) as "c0" from "orders"')).toEqual([{ c0: "3" }]);
    });

    test("an existence test answers whether its select finds a held row, and its negation the opposite", async () => {
        bindDatabase();

        const verdicts = [
            await db().from(orders).where(orders.id.eq(2)).exists(),
            await db().from(orders).where(orders.id.eq(9)).exists(),
            await db().from(orders).where(orders.id.eq(2)).notExists(),
            await db().from(orders).where(orders.id.eq(9)).notExists(),
            await db().from(tags).exists(),
        ];

        expect(verdicts).toEqual([true, false, false, true, false]);
    });

    test("an emptied fragment answers no rows and no affected row, every time or only the next time", async () => {
        const database = bindDatabase();

        database.answerNoRowsToNextStatementContaining('update "orders"');
        database.answerNoRowsToStatementsContaining('from "orders" where "orders"."id" = $1');

        const staleUpdate = await db().update(orders).set({ reference: "R-9" }).where(orders.id.eq(1)).execute();
        const laterUpdate = await db().update(orders).set({ reference: "R-9" }).where(orders.id.eq(1)).execute();
        const goneRows = [
            await db().from(orders).where(orders.id.eq(1)).get(),
            await db().from(orders).where(orders.id.eq(2)).get(),
        ];

        expect([staleUpdate, laterUpdate]).toEqual([0, 1]);
        expect(goneRows).toEqual([[], []]);
        expect(await db().from(orders).get()).toHaveLength(2);
    });

    test("an action set for the next statement containing a fragment runs while that statement is answered, before its rows come back, and once", async () => {
        const database = bindDatabase();
        const actionsSeen: (readonly [string, number])[] = [];
        const progress = { rowsBack: false };

        database.whileAnsweringNextStatementContaining('from "orders"', () =>
        {
            actionsSeen.push([progress.rowsBack ? "after the rows" : "while answering", database.statements().length]);
        });

        const firstRead = await db().from(orders).get();

        progress.rowsBack = true;

        const secondRead = await db().from(orders).get();

        // Recorded before the action ran, so the statement it ran inside is the first.
        expect(actionsSeen).toEqual([["while answering", 1]]);
        expect(firstRead).toHaveLength(2);
        expect(secondRead).toHaveLength(2);
    });

    test("an INSERT … ON CONFLICT skips a row whose conflict columns a held row matches: do nothing returns nothing, do update the held row", async () => {
        const database = bindDatabase();

        const skipped = await db().insert(orders).values({ reference: "R-1" }).onConflict(orders.reference).doNothing().returning().get();
        const updated = await db().insert(orders).values({ reference: "R-2" }).onConflict(orders.reference).doUpdate({ set: { reference: "R-2b" } }).returning().get();
        const inserted = await db().insert(orders).values({ reference: "R-5" }).onConflict(orders.reference).doNothing().returning().get();

        expect(skipped).toEqual([]);
        // The fake evaluates no SET: the held row comes back as it was.
        expect(updated).toEqual([{ id: 2, reference: "R-2" }]);
        expect(inserted).toEqual([{ id: 101, reference: "R-5" }]);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.key)).toEqual([101]);
    });

    test("a row a multi-row INSERT leaves a column out of sends nothing for it", async () => {
        const database = bindDatabase();

        await db().insert(tags).values([{ id: "tag-1", label: "blue" }, { id: "tag-2" } as never]).returning().get();

        expect(database.insertedRowsSoFar().map((insertedRow) => [...insertedRow.cells.keys()])).toEqual([["id", "label"], ["id"]]);
    });

    test("with an encryption manager, an encrypted column's cell is sent as ciphertext and read back as its plaintext", async () => {
        const database = FakeOrmDatabase.bind({ encryptionManager: makeEncryptionManager() });

        boundDatabases.push(database);

        const [stored] = await db().insert(notes).values({ body: "the plaintext" }).returning().get();
        const [sentBody] = database.statements()[0]?.parameters ?? [];

        expect(typeof sentBody).toBe("string");
        expect(sentBody).not.toBe("the plaintext");
        expect(stored?.body).toBe("the plaintext");
    });

    test("every statement is recorded with the side of the connection it ran on", async () => {
        const database = bindDatabase({ withReadReplica: true });

        await db().from(orders).get();
        await db().write.from(orders).get();

        expect(database.statements().map((statement) => statement.side)).toEqual([ConnectionSide.Read, ConnectionSide.Write]);
        expect(database.writeStatements()).toEqual([]);
    });

    test("a reshaped answer is what the next matching statement answers, made from the answer the fake would have given, which it still holds by, and is spent", async () => {
        const database = bindDatabase();

        database.reshapeAnswerToNextStatementContaining('insert into "orders"', (answer) => ({ ...answer, rows: answer.rows.toReversed() }));

        const reshaped = await db().insert(orders).values([{ reference: "R-3" }, { reference: "R-4" }]).returning().get();
        const answeredAsBefore = await db().insert(orders).values([{ reference: "R-5" }, { reference: "R-6" }]).returning().get();

        expect(reshaped.map((row) => row.reference)).toEqual(["R-4", "R-3"]);
        expect(answeredAsBefore.map((row) => row.reference)).toEqual(["R-5", "R-6"]);
        expect(await db().from(orders).where(orders.id.in([101, 102])).get()).toHaveLength(2);
    });

    test("the transactions setting and the extra connections reach the manager: a transaction retries a serialisation failure, and a named connection answers", async () => {
        const database = FakeOrmDatabase.bind({
            transactions: { defaultRetries: 1 },
            extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        }).hold("orders", [{ id: 1, reference: "R-1" }]);

        boundDatabases.push(database);
        database.failNextStatementContaining(
            'insert into "orders"',
            new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "insert into …", parameterCount: 1 })
        );

        await db().transaction(async (transaction) =>
        {
            await transaction.insert(orders).values({ reference: "R-2" }).execute();
        });

        expect(database.statements().map((statement) => statement.text).filter((statementText) => statementText === "begin")).toHaveLength(2);
        expect(await db("archive").from(orders).where(orders.id.eq(1)).get()).toEqual([{ id: 1, reference: "R-1" }]);
    });

    test("executeLatencyMs holds every statement for that long before it answers", async () => {
        bindDatabase({ executeLatencyMs: 30 });

        const startedAt = performance.now();
        const rows = await db().from(orders).where(orders.id.eq(1)).get();

        // Allowed a few milliseconds under the latency, since a timer may fire early.
        expect(performance.now() - startedAt).toBeGreaterThanOrEqual(25);
        expect(rows).toEqual([{ id: 1, reference: "R-1" }]);
    });

    test("replaceHeldRows() replaces what a table holds, so a later select finds a row changed or gone, and other tables keep theirs", async () => {
        const database = bindDatabase().hold("tags", [{ id: "a", label: "kept" }]);

        database.replaceHeldRows("orders", [{ id: 2, reference: "R-2b" }]);

        expect(await db().from(orders).get()).toEqual([{ id: 2, reference: "R-2b" }]);
        expect(await db().from(tags).get()).toEqual([{ id: "a", label: "kept" }]);

        database.replaceHeldRows("orders", []);

        expect(await db().from(orders).get()).toEqual([]);
    });

    test("statementsContaining() lists the statements whose text holds the fragment, in the order they ran, and none when no text does", async () => {
        const database = bindDatabase();

        await db().from(orders).where(orders.id.eq(1)).get();
        await db().from(tags).get();
        await db().from(orders).where(orders.id.eq(2)).get();

        expect(database.statementsContaining('from "orders"').map((statement) => statement.parameters)).toEqual([[1], [2]]);
        expect(database.statementsContaining('from "tags"')).toHaveLength(1);
        expect(database.statementsContaining("no statement holds this")).toEqual([]);
    });

    test("statementsSentDuring() hands back what the work returned and only the statements sent while it ran, and statementTexts() every text sent", async () => {
        const database = bindDatabase();

        await db().from(tags).get();

        const { result, statements } = await database.statementsSentDuring(async () => await db().from(orders).where(orders.id.eq(2)).get());

        expect(result).toEqual([{ id: 2, reference: "R-2" }]);
        expect(statements.map((statement) => statement.parameters)).toEqual([[2]]);
        expect(database.statementTexts()).toHaveLength(2);
        expect(database.statementTexts()[0]).toContain('from "tags"');
    });

    test("onlyStatementContaining() hands back the one statement holding the fragment, and fails naming how many did when none or two do", async () => {
        const database = bindDatabase();

        await db().from(orders).where(orders.id.eq(1)).get();
        await db().from(orders).where(orders.id.eq(2)).get();
        await db().from(tags).get();

        const statements = database.statements();

        expect(FakeOrmDatabase.onlyStatementContaining(statements, 'from "tags"').text).toContain('from "tags"');
        expect(() => FakeOrmDatabase.onlyStatementContaining(statements, 'from "orders"')).toThrow('Expected one statement containing from "orders", and 2 did.');
        expect(() => FakeOrmDatabase.onlyStatementContaining(statements, "nothing holds this")).toThrow("and 0 did.");
    });

    test("onlyStatementBeginning() hands back the one statement whose text begins with the text given, never one that only holds it further on, and fails naming how many did when none or two do", async () => {
        const database = bindDatabase();

        await db().statement('update "orders" set "reference" = $1 where "orders"."id" = $2', ["R-1b", 1]);
        await db().statement('delete from "orders" where "orders"."id" = $1', [2]);
        await db().statement('delete from "tags" where "tags"."id" = $1', ["tag-1"]);

        const statements = database.statements();

        expect(FakeOrmDatabase.onlyStatementBeginning(statements, 'delete from "orders"').parameters).toEqual([2]);
        expect(() => FakeOrmDatabase.onlyStatementBeginning(statements, '"orders"')).toThrow('Expected one statement beginning "orders", and 0 did.');
        expect(() => FakeOrmDatabase.onlyStatementBeginning(statements, "delete from")).toThrow("Expected one statement beginning delete from, and 2 did.");
    });

    test("boundValueAfter() hands back the value bound to the placeholder after the first condition given, and fails loud when there is no such condition or its placeholder binds nothing", async () => {
        const database = bindDatabase();

        await db().statement('update "orders" set "reference" = $1 where "orders"."id" = $2', ["R-1b", 1]);

        const [update] = database.statements();

        if (update === undefined)
        {
            throw new Error("The UPDATE the case sent was not recorded.");
        }

        const placeholderPastTheValues = { ...update, text: 'update "orders" set "reference" = $1 where "orders"."id" = $3' };

        expect(FakeOrmDatabase.boundValueAfter(update, '"orders"."id" =')).toBe(1);
        expect(FakeOrmDatabase.boundValueAfter(update, '"reference" =')).toBe("R-1b");
        expect(() => FakeOrmDatabase.boundValueAfter(update, '"orders"."reference" =')).toThrow("holds no condition '\"orders\".\"reference\" = $n'");
        expect(() => FakeOrmDatabase.boundValueAfter(placeholderPastTheValues, '"orders"."id" =')).toThrow("names no value the statement binds");
    });

    test("writeTextsAmong() keeps the INSERT, UPDATE and DELETE texts, in order, and leaves out every read", async () => {
        const database = bindDatabase();

        await db().from(orders).get();
        await db().statement('insert into "orders" ("reference") values ($1)', ["R-3"]);
        await db().statement('update "orders" set "reference" = $1 where "orders"."id" = $2', ["R-1b", 1]);
        await db().statement('delete from "orders" where "orders"."id" = $1', [2]);

        expect(FakeOrmDatabase.writeTextsAmong(database.statements()).map((statementText) => statementText.split(" ")[0])).toEqual(["insert", "update", "delete"]);
    });

    test("statementsOn() lists the statements one named connection ran, in the order it ran them, and none of another's", async () => {
        const database = bindDatabase({
            extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        });

        await db().from(orders).where(orders.id.eq(1)).get();
        await db("archive").from(orders).where(orders.id.eq(2)).get();
        await db("archive").from(orders).where(orders.id.eq(3)).get();

        expect(database.statementsOn("archive").map((statement) => statement.parameters)).toEqual([[2], [3]]);
        expect(database.statementsOn("primary").map((statement) => statement.parameters)).toEqual([[1]]);
        expect(database.statementsOn("unknown")).toEqual([]);
    });

    test("simulateDeathOfOpenConnections() ends every connection the fake opened: a statement running still answers, and the transaction around it is never sent its COMMIT", async () => {
        const database = bindDatabase();

        database.whileAnsweringNextStatementContaining('insert into "orders"', () =>
        {
            database.simulateDeathOfOpenConnections();
        });

        const failure = await FailureCapture.rejection(async () => await db().transaction(async (transaction) =>
        {
            await transaction.insert(orders).values({ reference: "R-3" }).execute();
        }), ConnectionLostError);

        expect(failure.message).toContain("the fake connection was killed");
        expect(database.statements().map((statement) => statement.text)).toEqual(["begin", 'insert into "orders" ("reference") values ($1)']);
    });
});
