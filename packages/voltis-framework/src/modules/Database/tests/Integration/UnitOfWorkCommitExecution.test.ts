import { afterEach, describe, expect, test } from "bun:test";

import { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ManualTransactionOpenError } from "@voltis/modules/Database/Errors/ManualTransactionOpenError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { duplicateOf } from "@voltis/modules/Database/Orm/Helpers/duplicateOf";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { FakeOrmAnswer, FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How a commit's plan is carried out, seen from outside: one statement
 * runs alone, two or more in a transaction of their own that the
 * configured retries re-run, and inside a transaction on the writes'
 * connection the writes go in a flush, a savepoint that rolls back
 * alone when it fails; a transaction on another connection or an open
 * `beginTransaction()` handle is refused, and every statement is built
 * before the first is sent. An INSERT's RETURNING is matched to its
 * objects by key, and an answer that does not match the plan fails with
 * `CommitIntegrityError`, saying whether the writes were rolled back; a
 * new object meeting a stored primary key is `UntrackedRowError`, and a
 * key the repository translates is the repository's own error; an
 * UPDATE that affects no row is `StaleEntityError`, while a DELETE of a
 * row already gone does nothing. Once the writes stand, the objects
 * take what was written, and a rollback takes it back.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });
const codes = table("codes", { code: text().primaryKey(), label: text(), note: text().default("unset") });
const tallies = table("tallies", { id: serial().primaryKey(), label: text() });
const counters = table("counters", { id: integer().identity({ generation: "by default" }).primaryKey(), label: text() });
const accounts = table("accounts", { id: idPrimaryKey(), email: text().unique(), handle: text().unique() });
const members = table("members", { id: uuidPrimaryKey(), email: text().unique() });
const archivedNotes = table("archived_notes", { id: idPrimaryKey(), body: text() }, { connection: "archive" });

/** The application's own error for an email another account holds. */
class EmailTakenError extends Error
{
    public constructor(options?: { cause?: unknown })
    {
        super("That email address belongs to another account.", options);
        this.name = "EmailTakenError";
    }
}

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class CodeRepository extends TableRepository<typeof codes>
{
    protected readonly table = codes;
}

class TallyRepository extends TableRepository<typeof tallies>
{
    protected readonly table = tallies;
}

class CounterRepository extends TableRepository<typeof counters>
{
    protected readonly table = counters;
}

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;
    protected override readonly duplicates = [duplicateOf(accounts.email, () => new EmailTakenError())];
}

class MemberRepository extends TableRepository<typeof members>
{
    protected readonly table = members;
    protected override readonly duplicates = [duplicateOf(members.email, () => new EmailTakenError({ cause: "the translation's own cause" }))];
}

class PlainMemberRepository extends TableRepository<typeof members>
{
    protected readonly table = members;
}

class ArchivedNoteRepository extends TableRepository<typeof archivedNotes>
{
    protected readonly table = archivedNotes;
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fresh fake per case: note 1, codes "C-1", account 1, and an `archive` connection beside `primary`. */
function bindDatabase(options: FakeOrmDatabaseOptions = {}): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind({
        extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        ...options,
    })
        .hold("notes", [{ id: 1, body: "As loaded" }])
        .hold("codes", [{ code: "C-1", label: "first", note: "stored" }])
        .hold("accounts", [{ id: 1, email: "ann@example.test", handle: "ann" }]);

    boundDatabases.push(database);

    return database;
}

function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    return transport;
}

/** Every statement a case sent after its reads: the writes, and any transaction around them. */
function writesAndTransactionsOf(database: FakeOrmDatabase): readonly string[]
{
    return database.statements()
        .map((statement) => statement.text)
        .filter((statementText) => statementText.startsWith("select ") === false);
}

function uniqueViolation(constraintName: string): UniqueViolationError
{
    return new UniqueViolationError(`duplicate key value violates unique constraint "${constraintName}"`, {
        sqlState: "23505",
        sql: "insert into …",
        parameterCount: 2,
        constraintName: constraintName,
    });
}

function serialisationFailure(): SerializationFailureError
{
    return new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "insert into …", parameterCount: 1 });
}

/** A failure no retry helps: a check the row breaks. */
function checkViolation(): QueryExecutionError
{
    return new QueryExecutionError("new row violates check constraint", { sqlState: "23514", sql: "insert into …", parameterCount: 1 });
}

/** An answer with its rows reshaped, the rest kept. */
function withRows(answer: FakeOrmAnswer, rows: FakeOrmAnswer["rows"]): FakeOrmAnswer
{
    return { ...answer, rows: rows, affectedCount: rows.length };
}

const NOTE_INSERT = 'insert into "notes" ("body") values ($1) returning "notes"."id" as "c0", "notes"."body" as "c1"';

/** Two uuids as the server stores and returns them: lowercase, in their hyphenated groups. */
const STORED_UUID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const SECOND_STORED_UUID = "b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12";

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restore of loggerRestorers.splice(0))
    {
        restore();
    }
});

describe("the transaction shape a commit takes", () => {
    test("one statement runs alone, in no transaction of its own", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual([NOTE_INSERT]);
    });

    test("two or more run in a transaction of their own", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            repository.stage(repository.make({ body: "second" }));
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(["begin", NOTE_INSERT, NOTE_INSERT, "commit"]);
    });

    test("the commit's own transaction retries a serialisation failure under defaultRetries, sending the same statements again, and applies only the attempt that stood", async () => {
        const database = bindDatabase({ transactions: { defaultRetries: 1 } });
        const notesRepository = new NoteRepository();
        const codesRepository = new CodeRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await (async () =>
            {
                const newNote = notesRepository.make({ body: "first" });

                notesRepository.stage(newNote);
                codesRepository.stage(codesRepository.make({ code: "C-2", label: "second" }));
                database.failNextStatementContaining('insert into "codes"', serialisationFailure());
                await database.engine.commit();

                return newNote;
            })();

            // The first attempt's INSERT returned 101 before the failure; the
            // object holds what the attempt that stood returned.
            expect((note as { id?: number }).id).toBe(102);
            expect(writesAndTransactionsOf(database).filter((statementText) => statementText === "begin" || statementText === "rollback" || statementText === "commit"))
                .toEqual(["begin", "rollback", "begin", "commit"]);
        });
    });

    test("inside a transaction on its connection, a commit flushes into it: its writes in a savepoint, released, and the transaction's own COMMIT", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "first" }));
                await database.engine.commit();
            });
        });

        expect(writesAndTransactionsOf(database)).toEqual([
            "begin",
            'savepoint "voltis_savepoint_1"',
            NOTE_INSERT,
            'release savepoint "voltis_savepoint_1"',
            "commit",
        ]);
    });

    test("a flush that fails rolls back to its savepoint: the transaction stays usable, its writes stay staged, and a later commit in it writes them", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "first" }));
                database.failNextStatementContaining('insert into "notes"', checkViolation());

                const flushFailure = await FailureCapture.rejection(async () => await database.engine.commit(), QueryExecutionError);

                expect(flushFailure.sqlState).toBe("23514");

                repository.stage(repository.make({ body: "second" }));
                await database.engine.commit();
            });
        });

        expect(writesAndTransactionsOf(database)).toEqual([
            "begin",
            'savepoint "voltis_savepoint_1"',
            NOTE_INSERT,
            'rollback to savepoint "voltis_savepoint_1"',
            'release savepoint "voltis_savepoint_1"',
            'savepoint "voltis_savepoint_2"',
            NOTE_INSERT,
            NOTE_INSERT,
            'release savepoint "voltis_savepoint_2"',
            "commit",
        ]);
    });
});

describe("refused before any SQL", () => {
    test("writes for one connection inside a transaction open on another are refused with CommitSpansConnectionsError, naming the transaction's connection and the writes'", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "for primary" }));

                const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitSpansConnectionsError);

                expect([refusal.reason, refusal.connectionNames]).toEqual(["ambient-transaction", ["archive", "primary"]]);

                database.engine.discard();
            }, { connection: "archive" });
        });

        expect(writesAndTransactionsOf(database)).toEqual(["begin", "commit"]);
    });

    test("a commit beside a beginTransaction() handle open on its connection is refused with ManualTransactionOpenError, and goes through once the handle settles", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();

            repository.stage(repository.make({ body: "first" }));

            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), ManualTransactionOpenError);

            expect(refusal.connectionName).toBe("primary");

            await handle.rollback();
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(["begin", "rollback", NOTE_INSERT]);
    });

    test("a later statement the query builder refuses sends nothing at all, not even the transaction: every statement is built before the first is sent", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            repository.stage(repository.make({ body: Promise.resolve("never awaited") as never }));

            await FailureCapture.rejection(async () => await database.engine.commit(), QueryBuildError);
        });

        expect(writesAndTransactionsOf(database)).toEqual([]);
    });
});

describe("an INSERT's RETURNING is matched to its objects by key", () => {
    test("rows that come back out of order each go to the object holding their key", async () => {
        const database = bindDatabase();
        const repository = new CodeRepository();

        const storedNotes = await runInTestRequestScope(async () =>
        {
            const madeCodes = [repository.make({ code: "C-2", label: "second" }), repository.make({ code: "C-3", label: "third" })];

            for (const madeCode of madeCodes)
            {
                repository.stage(madeCode);
            }

            database.reshapeAnswerToNextStatementContaining('insert into "codes"', (answer) => withRows(
                answer,
                answer.rows.toReversed().map((row) => ({ ...row, c2: `stored for ${String(row["c0"])}` }))
            ));
            await database.engine.commit();

            return madeCodes.map((madeCode) => repository.persisted(madeCode).note);
        });

        expect(storedNotes).toEqual(["stored for C-2", "stored for C-3"]);
    });

    test.each<[string, (answer: FakeOrmAnswer) => FakeOrmAnswer, string]>([
        ["a key it never sent", (answer) => withRows(answer, answer.rows.map((row, index) => (index === 0 ? { ...row, c0: "C-9" } : row))), "the INSERT returned primary keys other than the ones it sent"],
        ["one key twice", (answer) => withRows(answer, [answer.rows[0]!, answer.rows[0]!]), "the INSERT returned a row without its whole primary key, or one key twice"],
        ["a row without its key", (answer) => withRows(answer, answer.rows.map((row, index) => (index === 0 ? { ...row, c0: null } : row))), "the INSERT returned a row without its whole primary key, or one key twice"],
        ["one row fewer", (answer) => withRows(answer, answer.rows.slice(1)), "expected 2 row(s) back from the INSERT, received 1"],
    ])("a multi-row INSERT returning %s fails with CommitIntegrityError; run alone it has taken effect, so nothing is applied, its staged writes are cleared and its callbacks dropped, and a retried commit() writes nothing", async (_description, reshape, expectation) => {
        const database = bindDatabase();
        const repository = new CodeRepository();
        const ranCallbacks: string[] = [];

        const { refusal, madeCodes } = await runInTestRequestScope(async () =>
        {
            const madeCodes = [repository.make({ code: "C-2", label: "second" }), repository.make({ code: "C-3", label: "third" })];

            for (const madeCode of madeCodes)
            {
                repository.stage(madeCode);
            }

            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("after the mismatched commit");
            });
            database.reshapeAnswerToNextStatementContaining('insert into "codes"', reshape);

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            await database.engine.commit();

            return { refusal: integrityRefusal, madeCodes: madeCodes };
        });

        expect([refusal.tableName, refusal.rolledBack]).toEqual(["codes", false]);
        expect(refusal.message).toContain(
            `did not match the plan: ${expectation}. That statement has taken effect and cannot be rolled back: nothing was applied to ` +
            "the objects in memory, and the commit's staged writes were cleared and its afterCommit callbacks dropped, so a retried " +
            "commit() writes nothing twice."
        );
        expect(madeCodes.map((madeCode) => database.engine.isTracked(madeCode))).toEqual([false, false]);
        expect(database.writeStatements()).toHaveLength(1);
        expect(ranCallbacks).toEqual([]);
    });

    test("in the commit's own transaction, the same mismatch rolls the transaction back, its staged writes stay staged and its callbacks wait, and a retried commit() writes them", async () => {
        const database = bindDatabase();
        const codesRepository = new CodeRepository();
        const notesRepository = new NoteRepository();
        const ranCallbacks: string[] = [];

        const refusal = await runInTestRequestScope(async () =>
        {
            notesRepository.stage(notesRepository.make({ body: "first" }));
            codesRepository.stage(codesRepository.make({ code: "C-2", label: "second" }));
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("after the commit that stood");
            });
            database.reshapeAnswerToNextStatementContaining('insert into "codes"', (answer) => withRows(answer, []));

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            expect(ranCallbacks).toEqual([]);

            await database.engine.commit();

            return integrityRefusal;
        });

        expect(refusal.rolledBack).toBe(true);
        expect(refusal.message).toContain(
            "commit() was rolled back because the database's answer for table 'codes' did not match the plan: expected 1 row(s) back " +
            "from the INSERT, received 0. Nothing was applied to the objects in memory, and the commit's staged writes stay staged."
        );
        expect(writesAndTransactionsOf(database).filter((statementText) => ["begin", "rollback", "commit"].includes(statementText))).toEqual(["begin", "rollback", "begin", "commit"]);
        expect(ranCallbacks).toEqual(["after the commit that stood"]);
    });

    test.each<[string, (answer: FakeOrmAnswer) => FakeOrmAnswer, string]>([
        ["no row", (answer) => withRows(answer, []), "expected the INSERT to return one row holding its primary key, received 0 row(s)"],
        ["two rows", (answer) => withRows(answer, [answer.rows[0]!, { ...answer.rows[0]!, c0: 909 }]), "expected the INSERT to return one row holding its primary key, received 2 row(s)"],
        ["a row without its key", (answer) => withRows(answer, [{ ...answer.rows[0]!, c0: null }]), "expected the INSERT to return one row holding its primary key, received 1 row(s)"],
    ])("a one-row INSERT returning %s fails with CommitIntegrityError, and a retried commit() writes nothing", async (_description, reshape, expectation) => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            database.reshapeAnswerToNextStatementContaining('insert into "notes"', reshape);

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            await database.engine.commit();

            return integrityRefusal;
        });

        expect(refusal.message).toContain(expectation);
        expect(database.writeStatements()).toEqual([NOTE_INSERT]);
    });

    test("a one-row INSERT of an object holding its key, returning another key, fails with CommitIntegrityError: a table with a translation inserts its keyed rows one at a time", async () => {
        const database = bindDatabase();
        const repository = new MemberRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ email: "ann@example.test" }));
            database.reshapeAnswerToNextStatementContaining('insert into "members"', (answer) => withRows(
                answer,
                [{ ...answer.rows[0]!, c0: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11" }]
            ));

            return await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);
        });

        expect(refusal.message).toContain("the INSERT returned a primary key other than the one it sent");
    });

    test("keys spelled another way the server reads meet the stored form their INSERT returns: each row goes to its object, which then holds that form and is tracked under it", async () => {
        const database = bindDatabase();
        const repository = new PlainMemberRepository();

        await runInTestRequestScope(async () =>
        {
            const madeMembers = [
                repository.make({ id: STORED_UUID.toUpperCase(), email: "ann@example.test" }),
                repository.make({ id: `{${SECOND_STORED_UUID}}`, email: "bob@example.test" }),
            ];

            for (const madeMember of madeMembers)
            {
                repository.stage(madeMember);
            }

            // The server hands each key back as it stores it, in reverse.
            database.reshapeAnswerToNextStatementContaining('insert into "members"', (answer) => withRows(
                answer,
                answer.rows.toReversed().map((row) => ({ ...row, c0: String(row["c0"]).replace(/[{}]/g, "").toLowerCase() }))
            ));
            await database.engine.commit();

            expect(madeMembers.map((madeMember) => [madeMember.id, madeMember.email])).toEqual([
                [STORED_UUID, "ann@example.test"],
                [SECOND_STORED_UUID, "bob@example.test"],
            ]);
            expect(await repository.find(STORED_UUID)).toBe(madeMembers[0] as never);
        });

        // The find above answered from the identity map: one INSERT, no SELECT.
        expect(database.statements().map((statement) => statement.text.split(" ")[0])).toEqual(["insert"]);
    });

    test("a key spelled another way the server reads meets the stored form its one-row INSERT returns, as a table with a translation inserts it", async () => {
        const database = bindDatabase();
        const repository = new MemberRepository();

        const storedId = await runInTestRequestScope(async () =>
        {
            const madeMember = repository.make({ id: STORED_UUID.toUpperCase(), email: "ann@example.test" });

            repository.stage(madeMember);
            database.reshapeAnswerToNextStatementContaining('insert into "members"', (answer) => withRows(
                answer,
                [{ ...answer.rows[0]!, c0: STORED_UUID }]
            ));
            await database.engine.commit();

            return madeMember.id;
        });

        expect(storedId).toBe(STORED_UUID);
    });

    test("a text key is stored as written, so a returned key that differs from it only in case is another key, and refused", async () => {
        const database = bindDatabase();
        const repository = new CodeRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ code: "C-2", label: "second" }));
            database.reshapeAnswerToNextStatementContaining('insert into "codes"', (answer) => withRows(
                answer,
                [{ ...answer.rows[0]!, c0: "c-2" }]
            ));

            return await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);
        });

        expect(refusal.message).toContain("the INSERT returned primary keys other than the ones it sent");
    });
});

describe("a new object's INSERT meeting a stored primary key", () => {
    test.each<[string, () => void, string]>([
        ["a key the database generates", () =>
        {
            const repository = new NoteRepository();

            repository.stage(repository.make({ body: "first" }));
        }, "notes"],
        ["a key the application assigns", () =>
        {
            const repository = new CodeRepository();

            repository.stage(repository.make({ code: "C-2", label: "second" }));
        }, "codes"],
        ["a serial() key given by the caller", () =>
        {
            const repository = new TallyRepository();

            repository.stage(repository.make({ id: 7, label: "chosen key" }));
        }, "tallies"],
        ["an identity-by-default key given by the caller", () =>
        {
            const repository = new CounterRepository();

            repository.stage(repository.make({ id: 7, label: "chosen key" }));
        }, "counters"],
    ])("with %s fails with UntrackedRowError: primary-key-collision, carrying the violation, and nothing is applied", async (_description, stageNewRow, tableName) => {
        const database = bindDatabase();
        const violation = uniqueViolation(`${tableName}_pkey`);

        database.failNextStatementContaining(`insert into "${tableName}"`, violation);

        const refusal = await runInTestRequestScope(async () =>
        {
            stageNewRow();

            return await FailureCapture.rejection(async () => await database.engine.commit(), UntrackedRowError);
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName, refusal.cause]).toEqual(["primary-key-collision", tableName, null, violation]);
    });

    test("a violation of another key the repository does not translate is the violation itself", async () => {
        const database = bindDatabase();
        const repository = new AccountRepository();
        const violation = uniqueViolation("accounts_handle_key");

        database.failNextStatementContaining('insert into "accounts"', violation);

        const failure = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ email: "bob@example.test", handle: "ann" }));

            return await FailureCapture.rejection(async () => await database.engine.commit());
        });

        expect(failure).toBe(violation);
    });
});

describe("a key a table repository translates", () => {
    test("a staged row's INSERT violating it becomes the repository's own error, carrying the violation", async () => {
        const database = bindDatabase();
        const repository = new AccountRepository();
        const violation = uniqueViolation("accounts_email_key");

        database.failNextStatementContaining('insert into "accounts"', violation);

        const failure = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ email: "ann@example.test", handle: "bob" }));

            return await FailureCapture.rejection(async () => await database.engine.commit(), EmailTakenError);
        });

        expect(failure.cause).toBe(violation);
    });

    test("a staged row's UPDATE violating it is translated the same way", async () => {
        const database = bindDatabase();
        const repository = new AccountRepository();
        const violation = uniqueViolation("accounts_email_key");

        database.failNextStatementContaining('update "accounts"', violation);

        const failure = await runInTestRequestScope(async () =>
        {
            const account = await repository.findOrFail(1);

            account.email = "bob@example.test";
            repository.stage(account);

            return await FailureCapture.rejection(async () => await database.engine.commit(), EmailTakenError);
        });

        expect(failure.cause).toBe(violation);
    });

    test("an error the translation gave a cause of its own keeps it", async () => {
        const database = bindDatabase();
        const repository = new MemberRepository();

        database.failNextStatementContaining('insert into "members"', uniqueViolation("members_email_key"));

        const failure = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ email: "ann@example.test" }));

            return await FailureCapture.rejection(async () => await database.engine.commit(), EmailTakenError);
        });

        expect(failure.cause).toBe("the translation's own cause");
    });

    test("a table with a translation inserts one row per statement, so a violation names its own row, where one without batches its rows", async () => {
        const database = bindDatabase();
        const translatedRepository = new MemberRepository();
        const plainRepository = new PlainMemberRepository();

        await runInTestRequestScope(async () =>
        {
            translatedRepository.stage(translatedRepository.make({ email: "ann@example.test" }));
            translatedRepository.stage(translatedRepository.make({ email: "bob@example.test" }));
            await database.engine.commit();

            plainRepository.stage(plainRepository.make({ email: "cat@example.test" }));
            plainRepository.stage(plainRepository.make({ email: "dan@example.test" }));
            await database.engine.commit();
        });

        expect(database.writeStatements().map((statementText) => (statementText.match(/\(\$\d+, \$\d+\)/g) ?? []).length)).toEqual([1, 1, 2]);
    });
});

describe("an UPDATE or DELETE that does not affect the rows the plan named", () => {
    test("an unversioned UPDATE affecting no row fails with StaleEntityError, its version unchecked; nothing is applied, and the write stays staged", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        database.answerNoRowsToNextStatementContaining('update "notes"');

        const refusal = await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "Edited";
            repository.stage(note);

            const staleRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), StaleEntityError);

            await database.engine.commit();

            return staleRefusal;
        });

        expect([refusal.reason, refusal.tableName, refusal.entityName, refusal.versionChecked]).toEqual(["update-affected-no-row", "notes", null, false]);
        expect(refusal.message).toContain("Updating a row of table 'notes' affected no row: the row was deleted after this request loaded it.");
        expect(database.writeStatements()).toEqual(['update "notes" set "body" = $1 where "notes"."id" = $2', 'update "notes" set "body" = $1 where "notes"."id" = $2']);
    });

    test.each<[string, boolean]>([
        ["alone, it has taken effect", false],
        ["in the commit's own transaction, it is rolled back", true],
    ])("an UPDATE affecting several rows fails with CommitIntegrityError: %s", async (_description, inOwnTransaction) => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        database.reshapeAnswerToNextStatementContaining('update "notes"', (answer) => ({ ...answer, affectedCount: 2 }));

        const refusal = await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "Edited";
            repository.stage(note);

            if (inOwnTransaction)
            {
                repository.stage(repository.make({ body: "beside it" }));
            }

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            await database.engine.commit();

            return integrityRefusal;
        });

        // Run alone, the UPDATE stood, so its write left the staged set;
        // rolled back, it stayed staged, and the retry sends it again.
        expect(refusal.rolledBack).toBe(inOwnTransaction);
        expect(refusal.message).toContain("expected the UPDATE to affect one row, it affected 2");
        expect(database.writeStatements().filter((statementText) => statementText.startsWith('update "notes"'))).toHaveLength(inOwnTransaction ? 2 : 1);
    });

    test("a DELETE of a row already gone does nothing, and the object stops being tracked: the row is read afresh", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            repository.remove(note);
            database.answerNoRowsToNextStatementContaining('delete from "notes"');
            await database.engine.commit();

            expect(database.engine.isTracked(note)).toBe(false);

            const statementsBefore = database.statements().length;

            expect(await repository.findOrFail(1)).not.toBe(note);
            expect(database.statements().length).toBe(statementsBefore + 1);
        });
    });

    test("a DELETE affecting more rows than it named fails with CommitIntegrityError, and run alone, a retried commit() deletes nothing again", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        database.reshapeAnswerToNextStatementContaining('delete from "notes"', (answer) => ({ ...answer, affectedCount: 2 }));

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.remove(await repository.findOrFail(1));

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            await database.engine.commit();

            return integrityRefusal;
        });

        expect(refusal.message).toContain("expected the DELETE to affect at most 1 row(s), it affected 2");
        expect(database.writeStatements()).toEqual(['delete from "notes" where "notes"."id" = any($1)']);
    });
});

describe("once the writes stand, the objects take what was written", () => {
    test("an UPDATE's written values become the snapshot, so changing a column back to its loaded value is a change the next commit writes", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "Edited";
            repository.stage(note);
            await database.engine.commit();

            note.body = "As loaded";
            repository.stage(note);
            await database.engine.commit();
        });

        expect(database.statements().filter((statement) => statement.text.startsWith("update ")).map((statement) => statement.parameters)).toEqual([["Edited", 1], ["As loaded", 1]]);
    });

    test("a commit rolled back with its transaction takes back what it applied: a new row stops being tracked and loses its key, and an updated row's snapshot is what was loaded again", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const loadedNote = await repository.findOrFail(1);
            const newNote = repository.make({ body: "new" });

            const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                loadedNote.body = "Edited";
                repository.stage(loadedNote);
                repository.stage(newNote);
                await database.engine.commit();

                expect([(newNote as { id?: number }).id, database.engine.isTracked(newNote)]).toEqual([101, true]);

                throw new Error("the work after the commit fails, so its transaction rolls back");
            }), Error);

            expect(failure.message).toBe("the work after the commit fails, so its transaction rolls back");

            expect([Object.hasOwn(newNote, "id"), database.engine.isTracked(newNote)]).toEqual([false, false]);

            // The snapshot is back to what was loaded, so the edit still
            // in the object is a change again.
            repository.stage(loadedNote);
            await database.engine.commit();
        });

        expect(database.statements().filter((statement) => statement.text.startsWith("update ")).map((statement) => statement.parameters)).toEqual([["Edited", 1], ["Edited", 1]]);
    });

    test("an INSERT under a key the request holds another object for, whose row left the database without it, stops tracking that object, with a warning naming the table and no value", async () => {
        const transport = captureLogs();
        const database = bindDatabase();
        const repository = new CodeRepository();

        await runInTestRequestScope(async () =>
        {
            const heldCode = await repository.findOrFail("C-1");
            const newCode = repository.make({ code: "C-1", label: "inserted again" });

            repository.stage(newCode);
            await database.engine.commit();

            expect(database.engine.isTracked(heldCode)).toBe(false);
            expect(await repository.find("C-1")).toBe(newCode as never);
        });

        await log().flush();

        const warnings = transport.records().filter((record) => record.level === LogLevel.WARN);

        expect(warnings.map((record) => [record.message, record.context])).toEqual([[
            "A commit inserted a row of table 'codes' under a key this request had already loaded another object for: the row that object was loaded from had left the database outside the unit of work. That object is no longer tracked.",
            { table: "codes" },
        ]]);
    });
});

describe("the archive connection", () => {
    test("is reached by a table that names it, its writes going alone on it", async () => {
        const database = bindDatabase();
        const repository = new ArchivedNoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "archived" }));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual(['insert into "archived_notes" ("body") values ($1) returning "archived_notes"."id" as "c0", "archived_notes"."body" as "c1"']);
    });
});
