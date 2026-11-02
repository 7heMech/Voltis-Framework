import { afterEach, describe, expect, test } from "bun:test";

import { ColumnDecryptionError } from "@voltis/modules/Database/Errors/ColumnDecryptionError";
import { CommitInReadOnlyTransactionError } from "@voltis/modules/Database/Errors/CommitInReadOnlyTransactionError";
import { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { ManualTransactionOpenError } from "@voltis/modules/Database/Errors/ManualTransactionOpenError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { StatementTimeoutError } from "@voltis/modules/Database/Errors/StatementTimeoutError";
import { UniqueViolationError } from "@voltis/modules/Database/Errors/UniqueViolationError";
import { UnrepresentableNumericValueError } from "@voltis/modules/Database/Errors/UnrepresentableNumericValueError";
import { UnrepresentableTemporalValueError } from "@voltis/modules/Database/Errors/UnrepresentableTemporalValueError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { duplicateOf } from "@voltis/modules/Database/Orm/Helpers/duplicateOf";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import type { FakeOrmAnswer, FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * How a commit's plan is carried out, seen from outside: one statement
 * runs alone, two or more in a transaction of their own that the
 * configured retries re-run, and inside a read-write transaction on the
 * writes' connection the writes go in a flush, a savepoint that rolls
 * back alone when it fails; a transaction on another connection, an
 * open `beginTransaction()` handle and a read-only transaction on the
 * writes' connection are refused, in that order, a write staged inside
 * the read-only one being dropped at its COMMIT with a warning that
 * says where to commit it instead; and every statement is built before
 * the first is sent. An INSERT's RETURNING is matched to its
 * objects by key, and an answer that does not match the plan fails with
 * `CommitIntegrityError`, saying whether the writes were rolled back; a
 * new object meeting a stored primary key is `UntrackedRowError`, and a
 * key the repository translates is the repository's own error; an
 * UPDATE that affects no row is `StaleEntityError`, while a DELETE of a
 * row already gone does nothing. A lone INSERT whose returned row cannot
 * be decoded has stood, so it fails like an answer that does not match;
 * in a transaction, whose rollback undoes it, the decode failure stays
 * itself. A multi-row INSERT, and a DELETE over a composite key, are
 * split so no statement binds more than the 65,535 parameters one can
 * carry, and the statements run like any commit of several. Once the
 * writes stand, the objects take what was written, and a rollback takes
 * it back.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });
const arrayRows = table("array_rows", { id: integer().array().primaryKey(), body: text() });

class ArrayRowRepository extends TableRepository<typeof arrayRows>
{
    protected readonly table = arrayRows;
}
const codes = table("codes", { code: text().primaryKey(), label: text(), note: text().default("unset") });
const tallies = table("tallies", { id: serial().primaryKey(), label: text() });
const counters = table("counters", { id: integer().identity({ generation: "by default" }).primaryKey(), label: text() });
const accounts = table("accounts", { id: idPrimaryKey(), email: text().unique(), handle: text().unique() });
const members = table("members", { id: uuidPrimaryKey(), email: text().unique() });
const archivedNotes = table("archived_notes", { id: idPrimaryKey(), body: text() }, { connection: "archive" });
const scores = table("scores", { code: text().primaryKey(), points: bigint().asNumber() });
const passes = table("passes", { id: idPrimaryKey(), holder: text(), validUntil: timestamptz().nullable() });
const secrets = table("secrets", { id: idPrimaryKey(), secret: text().encrypted() });

type WideCellName = `cell${number}`;
type KeyPartName = `part${number}`;

/**
 * A table of 255 columns, its key and 254 text cells, so 257 new rows
 * bind exactly the 65,535 parameters one statement can carry, and a
 * 258th row passes that limit.
 */
const WIDE_CELL_NAMES: readonly WideCellName[] = Array.from({ length: 254 }, (_, index): WideCellName => `cell${index + 1}`);
// Assigned rather than spread: a spread drops the cells' template-literal
// index signature from the declaration's type, and with it every cell.
const wideRows = table("wide_rows", Object.assign(
    { id: integer().primaryKey() },
    Object.fromEntries(WIDE_CELL_NAMES.map((cellName) => [cellName, text()])) as Record<WideCellName, ReturnType<typeof text>>
));

/** A text column with a default, which a row may leave out. */
function defaultedTextColumn()
{
    return text().default("unset");
}

/**
 * The same 255 columns, every cell with a default, so a row may leave
 * any cell out and bind nothing for it.
 */
const defaultedWideRows = table("defaulted_wide_rows", Object.assign(
    { id: integer().primaryKey() },
    Object.fromEntries(WIDE_CELL_NAMES.map((cellName) => [cellName, defaultedTextColumn()])) as Record<WideCellName, ReturnType<typeof defaultedTextColumn>>
));

/**
 * A table keyed by 16 columns, so a DELETE, which binds a value per key
 * column for each row, takes 4,095 rows — 65,535 divided by 16, rounded
 * down, 65,520 parameters — and a 4,096th row would pass the limit.
 */
const KEY_PART_NAMES: readonly KeyPartName[] = Array.from({ length: 16 }, (_, index): KeyPartName => `part${index + 1}`);
const ledgerEntries = table(
    "ledger_entries",
    Object.assign(
        {},
        Object.fromEntries(KEY_PART_NAMES.map((partName) => [partName, integer()])) as Record<KeyPartName, ReturnType<typeof integer>>,
        { label: text() }
    ),
    { primaryKey: KEY_PART_NAMES }
);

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

class ScoreRepository extends TableRepository<typeof scores>
{
    protected readonly table = scores;
}

class PassRepository extends TableRepository<typeof passes>
{
    protected readonly table = passes;
}

class SecretRepository extends TableRepository<typeof secrets>
{
    protected readonly table = secrets;
}

class WideRowRepository extends TableRepository<typeof wideRows>
{
    protected readonly table = wideRows;
}

class LedgerEntryRepository extends TableRepository<typeof ledgerEntries>
{
    protected readonly table = ledgerEntries;
}

class DefaultedWideRowRepository extends TableRepository<typeof defaultedWideRows>
{
    protected readonly table = defaultedWideRows;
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

/** The server cancelling the statement at its timeout. */
function statementTimeout(): StatementTimeoutError
{
    return new StatementTimeoutError("canceling statement due to statement timeout", { sqlState: "57014", sql: "insert into …", parameterCount: 1 });
}

function deadlock(): DeadlockDetectedError
{
    return new DeadlockDetectedError("deadlock detected", { sqlState: "40P01", sql: "insert into …", parameterCount: 1 });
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

/** Runs `work` inside one or more transactions, handing back what it returned. */
type TransactionArrangement = <ResultType>(database: FakeOrmDatabase, work: () => Promise<ResultType>) => Promise<ResultType>;

/** One way a read-only transaction opens on `primary`, and the sides it runs on. */
type ReadOnlyTransactionOpening = {
    readonly withReadReplica: boolean;

    /** The side it is opened on, which a refusal names. */
    readonly side: ConnectionSide;

    /**
     * The side of the pool its statements run on: the one pool, on a
     * connection with no read side.
     */
    readonly statementSide: ConnectionSide;
    readonly open: TransactionArrangement;
};

/**
 * Every way a read-only transaction opens on `primary`: by its option
 * alone, routed to the read side, and pinned to either side.
 */
const READ_ONLY_TRANSACTION_OPENINGS: Readonly<Record<string, ReadOnlyTransactionOpening>> = {
    "transactional() with readOnly: true, on a connection with no read side": {
        withReadReplica: false,
        side: ConnectionSide.Write,
        statementSide: ConnectionSide.Write,
        open: async (database, work) => await database.engine.transactional(work, { readOnly: true }),
    },
    "transactional() with readOnly: true, which routes to the read side": {
        withReadReplica: true,
        side: ConnectionSide.Read,
        statementSide: ConnectionSide.Read,
        open: async (database, work) => await database.engine.transactional(work, { readOnly: true }),
    },
    "db().transaction() with readOnly: true, which routes to the read side": {
        withReadReplica: true,
        side: ConnectionSide.Read,
        statementSide: ConnectionSide.Read,
        open: async (_database, work) => await db().transaction(work, { readOnly: true }),
    },
    "db().read.transaction(), on the read side": {
        withReadReplica: true,
        side: ConnectionSide.Read,
        statementSide: ConnectionSide.Read,
        open: async (_database, work) => await db().read.transaction(work, { readOnly: true }),
    },
    "db().read.transaction() on a connection with no read side, which pins it to the read side of the one pool": {
        withReadReplica: false,
        side: ConnectionSide.Read,
        statementSide: ConnectionSide.Write,
        open: async (_database, work) => await db().read.transaction(work, { readOnly: true }),
    },
    "db().write.transaction() with readOnly: true, pinned to the write side beside a read side": {
        withReadReplica: true,
        side: ConnectionSide.Write,
        statementSide: ConnectionSide.Write,
        open: async (_database, work) => await db().write.transaction(work, { readOnly: true }),
    },
};

/**
 * A read-write transaction on `primary`, the writes' connection, with a
 * read-only one on `archive` around it or inside it.
 */
const READ_WRITE_TRANSACTION_ON_THE_WRITES_CONNECTION: Readonly<Record<string, TransactionArrangement>> = {
    "a read-write transaction on primary nested inside a read-only one on archive": async (database, work) =>
        await database.engine.transactional(async () => await database.engine.transactional(work), { connection: "archive", readOnly: true }),
    "a read-only transaction on archive nested inside a read-write one on primary": async (database, work) =>
        await database.engine.transactional(async () => await database.engine.transactional(work, { connection: "archive", readOnly: true })),
};

/**
 * A read-only transaction on `primary`, the writes' connection, with a
 * read-write one on `archive` around it or inside it.
 */
const READ_ONLY_TRANSACTION_ON_THE_WRITES_CONNECTION: Readonly<Record<string, TransactionArrangement>> = {
    "a read-write transaction on archive nested inside a read-only one on primary": async (database, work) =>
        await database.engine.transactional(async () => await database.engine.transactional(work, { connection: "archive" }), { readOnly: true }),
    "a read-only transaction on primary nested inside a read-write one on archive": async (database, work) =>
        await database.engine.transactional(async () => await database.engine.transactional(work, { readOnly: true }), { connection: "archive" }),
};

/**
 * Stages a new note, for `primary`, and hands back how its commit was
 * refused, dropping the staged write so the transaction around it ends
 * with nothing left over.
 */
async function refusedCommitOfANewNote(database: FakeOrmDatabase): Promise<CommitInReadOnlyTransactionError>
{
    const repository = new NoteRepository();

    repository.stage(repository.make({ body: "first" }));

    const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitInReadOnlyTransactionError);

    database.engine.discard();

    return refusal;
}

/** The statements a case sent on one connection, by their text. */
function statementTextsOn(database: FakeOrmDatabase, connectionName: string): readonly string[]
{
    return database.statementsOn(connectionName).map((statement) => statement.text);
}

/**
 * An int8 cell as the server sends one, as text: 2^53 + 1, past the
 * largest integer an `asNumber()` column carries exactly.
 */
const UNSAFE_INT8_TEXT = "9007199254740993";

/**
 * What a lone INSERT's `CommitIntegrityError` says when a row it
 * returned could not be decoded: the phrase only that path writes,
 * then what a statement run on its own does with its writes.
 */
const UNDECODABLE_LONE_INSERT_MESSAGE =
    "the database's answer did not match the plan: the INSERT returned a row that could not be decoded as the table " +
    "declares its columns (this error's cause says why). That statement has taken effect and cannot be rolled back: " +
    "nothing was applied to the objects in memory, and the commit's staged writes were cleared and its afterCommit " +
    "callbacks dropped, so a retried commit() writes nothing twice.";

/** An answer whose row at `rowIndex` holds `cell` under `alias`, the rest kept. */
function withCellReplaced(answer: FakeOrmAnswer, rowIndex: number, alias: string, cell: string): FakeOrmAnswer
{
    return withRows(answer, answer.rows.map((row, index) => (index === rowIndex ? { ...row, [alias]: cell } : row)));
}

/**
 * Each statement a case sent after its reads, as its command word and
 * the number of parameters it bound: `["insert", 65535]`.
 */
function parametersPerStatementOf(database: FakeOrmDatabase): readonly (readonly [string, number])[]
{
    return database.statements()
        .filter((statement) => statement.text.startsWith("select ") === false)
        .map((statement): readonly [string, number] => [statement.text.split(" ")[0] ?? "", statement.parameters.length]);
}

/** Stages `count` new wide rows, keyed 1 to `count`, every column given a value, and hands them back in staging order. */
function stageWideRows(repository: WideRowRepository, count: number): readonly object[]
{
    return Array.from({ length: count }, (_, index) =>
    {
        const cells = Object.fromEntries(WIDE_CELL_NAMES.map((cellName) => [cellName, `${cellName} of row ${index + 1}`]));
        const wideRow = repository.make({ id: index + 1, ...(cells as Record<WideCellName, string>) });

        repository.stage(wideRow);

        return wideRow;
    });
}

/** `count` stored ledger entries, each keyed by its number in its first key column and zero in the others. */
function storedLedgerEntries(count: number): readonly Record<string, number | string>[]
{
    return Array.from({ length: count }, (_, index) => ({
        ...Object.fromEntries(KEY_PART_NAMES.map((partName, partIndex) => [partName, partIndex === 0 ? index + 1 : 0])),
        label: `entry ${index + 1}`,
    }));
}

/**
 * The number of each ledger entry the DELETEs named, in the order they
 * named them: a DELETE over the composite key binds each row's key
 * columns in turn, so every 16th parameter is a row's first key column.
 */
function deletedLedgerEntryNumbersOf(database: FakeOrmDatabase): readonly unknown[]
{
    return database.statements()
        .filter((statement) => statement.text.startsWith('delete from "ledger_entries"'))
        .flatMap((statement) => statement.parameters.filter((_, index) => index % KEY_PART_NAMES.length === 0));
}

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

describe("a commit inside a read-only transaction", () => {
    // The server refuses a read-only transaction's writes to the
    // application's tables, so a commit that flushed into one would send
    // writes only to have them refused — on a replica, when the
    // transaction runs there.
    test.each(Object.entries(READ_ONLY_TRANSACTION_OPENINGS))(
        "%s: a commit with writes inside it is refused with CommitInReadOnlyTransactionError before any SQL, naming the connection and the side",
        async (_openingName, opening) => {
            const database = bindDatabase({ withReadReplica: opening.withReadReplica });

            const refusal = await runInTestRequestScope(async () =>
                await opening.open(database, async () => await refusedCommitOfANewNote(database))
            );

            expect([refusal.connectionName, refusal.side]).toEqual(["primary", opening.side]);
            expect(refusal.message).toContain(
                `commit() ran inside a read-only transaction on the ${opening.side} side of connection 'primary', ` +
                `where the server refuses writes to the application's tables`
            );

            // The transaction's own BEGIN and COMMIT and nothing else: no
            // savepoint for a flush, no INSERT, on either side.
            expect(database.statements().map((statement) => [statement.side, statement.text])).toEqual([
                [opening.statementSide, "begin read only"],
                [opening.statementSide, "commit"],
            ]);
        }
    );

    test.each<[string, (repository: NoteRepository) => Promise<void>]>([
        [
            "an edited row's UPDATE",
            async (repository) =>
            {
                const note = await repository.findOrFail(1);

                note.body = "edited inside";
                repository.stage(note);
            },
        ],
        [
            "a removed row's DELETE",
            async (repository) =>
            {
                repository.remove(await repository.findOrFail(1));
            },
        ],
        [
            "two writes, a new row's INSERT beside an edited row's UPDATE",
            async (repository) =>
            {
                const note = await repository.findOrFail(1);

                note.body = "edited inside";
                repository.stage(note);
                repository.stage(repository.make({ body: "made inside" }));
            },
        ],
    ])("%s, inside a read-only transaction, is refused with CommitInReadOnlyTransactionError before any SQL, as an INSERT is", async (_writes, stageWrites) => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const refusal = await runInTestRequestScope(async () =>
            await database.engine.transactional(async () =>
            {
                await stageWrites(repository);

                const commitRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitInReadOnlyTransactionError);

                database.engine.discard();

                return commitRefusal;
            }, { readOnly: true })
        );

        expect([refusal.connectionName, refusal.side]).toEqual(["primary", ConnectionSide.Write]);
        expect(writesAndTransactionsOf(database)).toEqual(["begin read only", "commit"]);
    });

    test("a savepoint scope opened through the transaction handle runs in the read-only transaction, so a commit inside it is refused too, and the scope releases with nothing written", async () => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () =>
            await db().transaction(async (transaction) =>
                await transaction.savepoint(async () => await refusedCommitOfANewNote(database)),
            { readOnly: true })
        );

        expect([refusal.connectionName, refusal.side]).toEqual(["primary", ConnectionSide.Write]);
        expect(writesAndTransactionsOf(database)).toEqual([
            "begin read only",
            'savepoint "voltis_savepoint_1"',
            'release savepoint "voltis_savepoint_1"',
            "commit",
        ]);
    });

    test("beside a beginTransaction() handle open on the writes' connection, the handle is what refuses the commit: ManualTransactionOpenError comes first, as it does beside any transaction", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();

            try
            {
                return await db().transaction(async () =>
                {
                    repository.stage(repository.make({ body: "inside" }));

                    const commitRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), ManualTransactionOpenError);

                    database.engine.discard();

                    return commitRefusal;
                }, { readOnly: true });
            }
            finally
            {
                await handle.rollback();
            }
        });

        expect(refusal.connectionName).toBe("primary");
        expect(writesAndTransactionsOf(database)).toEqual(["begin", "rollback", "begin read only", "commit"]);
    });

    test.each<[string, number, string]>([
        [
            "one write, in the singular",
            1,
            "The transaction on 'primary' committed with 1 staged write that no commit() inside it took, so it was never " +
            "written and is dropped. The transaction was read-only, and refuses a commit with writes: stage and commit the " +
            "write after it ends, or in a read-write transaction.",
        ],
        [
            "two writes, in the plural",
            2,
            "The transaction on 'primary' committed with 2 staged writes that no commit() inside it took, so they were never " +
            "written and are dropped. The transaction was read-only, and refuses a commit with writes: stage and commit the " +
            "writes after it ends, or in a read-write transaction.",
        ],
    ])("writes staged inside a read-only transaction and never written there are dropped at its COMMIT with a warning that says to stage and commit them after the transaction, not to commit inside it: %s", async (_count, stagedWriteCount, expectedWarning) => {
        const transport = captureLogs();
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                for (let writeNumber = 1; writeNumber <= stagedWriteCount; writeNumber += 1)
                {
                    repository.stage(repository.make({ body: `staged inside, number ${writeNumber}` }));
                }

                await FailureCapture.rejection(async () => await database.engine.commit(), CommitInReadOnlyTransactionError);
            }, { readOnly: true });

            // The dropped writes are gone: a commit after the transaction has nothing of them to write.
            await database.engine.commit();
        });

        await log().flush();

        const transactionEndWarnings = transport.records()
            .filter((record) => record.level === LogLevel.WARN && record.message.startsWith("The transaction on"))
            .map((record) => [record.message, record.context]);

        expect(transactionEndWarnings).toEqual([[
            expectedWarning,
            { connection: "primary", droppedWriteCount: stagedWriteCount, droppedWritesByTable: { notes: stagedWriteCount } },
        ]]);
        expect(writesAndTransactionsOf(database)).toEqual(["begin read only", "commit"]);
    });

    test("the refusal leaves the writes staged and the callbacks queued before the transaction as they were, so a commit after it writes them and runs them", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const callbackRuns: string[] = [];

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            database.engine.afterCommit(() =>
            {
                callbackRuns.push("ran");
            });

            await database.engine.transactional(async () =>
            {
                await FailureCapture.rejection(async () => await database.engine.commit(), CommitInReadOnlyTransactionError);
            }, { readOnly: true });

            expect(callbackRuns).toEqual([]);

            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(["begin read only", "commit", NOTE_INSERT]);
        expect(callbackRuns).toEqual(["ran"]);
    });

    test("a commit with nothing to write is not refused: it sends nothing, and the callbacks it takes run after the read-only transaction's COMMIT", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const statementsSeenByCallback: (readonly string[])[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                // A loaded row staged with nothing changed has no write to make.
                repository.stage(await repository.findOrFail(1));
                database.engine.afterCommit(() =>
                {
                    statementsSeenByCallback.push(writesAndTransactionsOf(database));
                });

                await database.engine.commit();

                expect(statementsSeenByCallback).toEqual([]);
            }, { readOnly: true });
        });

        expect(statementsSeenByCallback).toEqual([["begin read only", "commit"]]);
    });

    test("a transactional() nested inside a read-only one joins it as a savepoint scope, so a commit inside the nested one is refused too, and the scope releases with nothing written", async () => {
        const database = bindDatabase();

        const refusal = await runInTestRequestScope(async () =>
            await database.engine.transactional(async () =>
                await database.engine.transactional(async () => await refusedCommitOfANewNote(database)),
            { readOnly: true })
        );

        expect([refusal.connectionName, refusal.side]).toEqual(["primary", ConnectionSide.Write]);
        expect(writesAndTransactionsOf(database)).toEqual([
            "begin read only",
            'savepoint "voltis_savepoint_1"',
            'release savepoint "voltis_savepoint_1"',
            "commit",
        ]);
    });

    test.each(Object.entries(READ_WRITE_TRANSACTION_ON_THE_WRITES_CONNECTION))(
        "%s: the read-write transaction on the writes' connection takes the commit, which flushes into it",
        async (_arrangementName, arrangement) => {
            const database = bindDatabase();
            const repository = new NoteRepository();

            await runInTestRequestScope(async () =>
                await arrangement(database, async () =>
                {
                    repository.stage(repository.make({ body: "first" }));
                    await database.engine.commit();
                })
            );

            expect(statementTextsOn(database, "primary")).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                NOTE_INSERT,
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
            expect(statementTextsOn(database, "archive")).toEqual(["begin read only", "commit"]);
        }
    );

    test.each(Object.entries(READ_ONLY_TRANSACTION_ON_THE_WRITES_CONNECTION))(
        "%s: the read-only transaction on the writes' connection refuses the commit, wherever it sits, with nothing sent for it",
        async (_arrangementName, arrangement) => {
            const database = bindDatabase();

            const refusal = await runInTestRequestScope(async () =>
                await arrangement(database, async () => await refusedCommitOfANewNote(database))
            );

            expect([refusal.connectionName, refusal.side]).toEqual(["primary", ConnectionSide.Write]);
            expect(statementTextsOn(database, "primary")).toEqual(["begin read only", "commit"]);
            expect(statementTextsOn(database, "archive")).toEqual(["begin", "commit"]);
        }
    );

    test("writes for a connection with no transaction open on it, inside a read-only transaction on another, are refused as spanning connections, as inside any transaction there", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const refusal = await runInTestRequestScope(async () =>
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "for primary" }));

                const commitRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitSpansConnectionsError);

                database.engine.discard();

                return commitRefusal;
            }, { connection: "archive", readOnly: true })
        );

        expect([refusal.reason, refusal.connectionNames]).toEqual(["ambient-transaction", ["archive", "primary"]]);
        expect(statementTextsOn(database, "primary")).toEqual([]);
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

describe("an INSERT whose returned row cannot be decoded", () => {
    test("run alone, a one-row INSERT whose returned key is past what asNumber() carries has stood: CommitIntegrityError, not rolled back, carries the decode failure as its cause, and its write leaves the staged set and its callbacks are dropped, so a retried commit() inserts nothing again", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        const { refusal, madeNote } = await runInTestRequestScope(async () =>
        {
            const newNote = repository.make({ body: "first" });

            repository.stage(newNote);
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("after the commit whose row could not be decoded");
            });
            // The server stored the row and sent its generated key back as
            // int8 text, past what the asNumber() key column can carry.
            database.reshapeAnswerToNextStatementContaining('insert into "notes"', (answer) => withCellReplaced(answer, 0, "c0", UNSAFE_INT8_TEXT));

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            // Nothing was applied: the object is new, and holds no key.
            expect(Object.hasOwn(newNote, "id")).toBe(false);

            await database.engine.commit();

            return { refusal: integrityRefusal, madeNote: newNote };
        });

        expect([refusal.tableName, refusal.rolledBack]).toEqual(["notes", false]);
        expect(refusal.message).toContain(`commit() ran one statement on its own for table 'notes', and ${UNDECODABLE_LONE_INSERT_MESSAGE}`);
        // The cause quotes the cell, as its own class does; the error's own
        // message names no value.
        expect(refusal.message).not.toContain(UNSAFE_INT8_TEXT);
        expect(refusal.cause).toBeInstanceOf(UnrepresentableNumericValueError);
        expect((refusal.cause as UnrepresentableNumericValueError).declaredDecode).toBe("number");
        expect(database.engine.isTracked(madeNote)).toBe(false);
        expect(database.writeStatements()).toEqual([NOTE_INSERT]);
        expect(ranCallbacks).toEqual([]);
    });

    test.each<[string, () => QueryExecutionError, abstract new (...constructorArguments: never[]) => QueryExecutionError, QueryExecutionError["code"]]>([
        ["a check the row breaks", checkViolation, QueryExecutionError, "database-query-failed"],
        ["a statement timeout", statementTimeout, StatementTimeoutError, "database-statement-timeout"],
        ["a deadlock", deadlock, DeadlockDetectedError, "database-deadlock-detected"],
        ["a serialisation failure", serialisationFailure, SerializationFailureError, "database-serialization-failure"],
    ])("run alone, an INSERT the server refuses with %s has not stood, so it is no decode failure: the refusal propagates as itself, the write stays staged and its callbacks wait, and a retried commit() writes the row and runs them", async (_refusalName, makeRefusal, refusalClass, refusalCode) => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("after the commit that stood");
            });
            database.failNextStatementContaining('insert into "notes"', makeRefusal());

            const serverRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), refusalClass);

            expect(ranCallbacks).toEqual([]);

            await database.engine.commit();

            return serverRefusal;
        });

        expect(refusal.code).toBe(refusalCode);
        expect(database.writeStatements()).toEqual([NOTE_INSERT, NOTE_INSERT]);
        expect(ranCallbacks).toEqual(["after the commit that stood"]);
    });

    test("run alone, a multi-row INSERT of keyed rows, one of which comes back holding a cell its decode cannot carry, fails the same way: every write it held leaves the staged set", async () => {
        const database = bindDatabase();
        const repository = new ScoreRepository();

        const { refusal, madeScores } = await runInTestRequestScope(async () =>
        {
            const newScores = [repository.make({ code: "S-1", points: 1 }), repository.make({ code: "S-2", points: 2 })];

            for (const newScore of newScores)
            {
                repository.stage(newScore);
            }

            database.reshapeAnswerToNextStatementContaining('insert into "scores"', (answer) => withCellReplaced(answer, 1, "c1", UNSAFE_INT8_TEXT));

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            await database.engine.commit();

            return { refusal: integrityRefusal, madeScores: newScores };
        });

        expect([refusal.tableName, refusal.rolledBack]).toEqual(["scores", false]);
        expect(refusal.message).toContain(UNDECODABLE_LONE_INSERT_MESSAGE);
        expect(refusal.cause).toBeInstanceOf(UnrepresentableNumericValueError);
        expect(madeScores.map((madeScore) => database.engine.isTracked(madeScore))).toEqual([false, false]);
        expect(database.writeStatements()).toEqual([
            'insert into "scores" ("code", "points") values ($1, $2), ($3, $4) returning "scores"."code" as "c0", "scores"."points" as "c1"',
        ]);
    });

    test("run alone, an INSERT whose returned temporal cell the driver cannot represent fails the same way, the driver's refusal its cause", async () => {
        const database = bindDatabase();
        const repository = new PassRepository();
        // The driver's pinned type parser refuses the 'infinity' the column
        // holds once the server has run the INSERT, and the adapter rejects
        // the statement with that refusal as it is.
        const driverRefusal = new UnrepresentableTemporalValueError("timestamptz", "infinity");

        database.failNextStatementContaining('insert into "passes"', driverRefusal);

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ holder: "Ann" }));

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            await database.engine.commit();

            return integrityRefusal;
        });

        expect([refusal.tableName, refusal.rolledBack]).toEqual(["passes", false]);
        expect(refusal.message).toContain(UNDECODABLE_LONE_INSERT_MESSAGE);
        expect(refusal.cause).toBe(driverRefusal);
        expect(database.writeStatements().filter((statementText) => statementText.startsWith('insert into "passes"'))).toHaveLength(1);
    });

    test("run alone, an INSERT whose returned encrypted cell does not decrypt fails the same way, the decryption failure its cause", async () => {
        const database = bindDatabase({ encryptionManager: makeEncryptionManager() });
        const repository = new SecretRepository();

        const refusal = await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ secret: "the plaintext" }));
            // The row came back holding text no key decrypts in place of the
            // token the INSERT sent: a trigger rewrote the cell.
            database.reshapeAnswerToNextStatementContaining('insert into "secrets"', (answer) => withCellReplaced(answer, 0, "c1", "not a token"));

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            await database.engine.commit();

            return integrityRefusal;
        });

        expect([refusal.tableName, refusal.rolledBack]).toEqual(["secrets", false]);
        expect(refusal.message).toContain(UNDECODABLE_LONE_INSERT_MESSAGE);
        expect(refusal.cause).toBeInstanceOf(ColumnDecryptionError);
        expect((refusal.cause as ColumnDecryptionError).column).toBe("secret");
        expect(database.writeStatements().filter((statementText) => statementText.startsWith('insert into "secrets"'))).toHaveLength(1);
    });

    test.each<[string, string, number | null]>([
        ["2^53 - 1, the largest integer asNumber() carries, decodes: the INSERT is applied", "9007199254740991", 9007199254740991],
        ["-(2^53 - 1), the smallest, decodes too", "-9007199254740991", -9007199254740991],
        ["2^53, one past the largest, does not: the INSERT has stood, its write is cleared", "9007199254740992", null],
        ["-2^53, one past the smallest, does not either", "-9007199254740992", null],
    ])("a lone INSERT whose key comes back as %s", async (_description, returnedKeyText, appliedKey) => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const newNote = repository.make({ body: "first" });

            repository.stage(newNote);
            database.reshapeAnswerToNextStatementContaining('insert into "notes"', (answer) => withCellReplaced(answer, 0, "c0", returnedKeyText));

            const commitFailure = await database.engine.commit().then(() => null, (failure: unknown) => failure);

            await database.engine.commit();

            return { commitFailure: commitFailure, heldKey: (newNote as { id?: number }).id ?? null, isTracked: database.engine.isTracked(newNote) };
        });

        if (appliedKey === null)
        {
            expect(outcome.commitFailure).toBeInstanceOf(CommitIntegrityError);
            expect((outcome.commitFailure as CommitIntegrityError).rolledBack).toBe(false);
            expect((outcome.commitFailure as CommitIntegrityError).cause).toBeInstanceOf(UnrepresentableNumericValueError);
        }
        else
        {
            expect(outcome.commitFailure).toBeNull();
        }

        expect([outcome.heldKey, outcome.isTracked]).toEqual([appliedKey, appliedKey !== null]);
        expect(database.writeStatements()).toEqual([NOTE_INSERT]);
    });

    test("in the commit's own transaction, the same decode failure rolls the transaction back and propagates as itself: the writes stay staged, the callbacks wait, and a retried commit() writes them", async () => {
        const database = bindDatabase();
        const notesRepository = new NoteRepository();
        const codesRepository = new CodeRepository();
        const ranCallbacks: string[] = [];

        const decodeFailure = await runInTestRequestScope(async () =>
        {
            notesRepository.stage(notesRepository.make({ body: "first" }));
            codesRepository.stage(codesRepository.make({ code: "C-2", label: "second" }));
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("after the commit that stood");
            });
            database.reshapeAnswerToNextStatementContaining('insert into "notes"', (answer) => withCellReplaced(answer, 0, "c0", UNSAFE_INT8_TEXT));

            const rolledBackFailure = await FailureCapture.rejection(async () => await database.engine.commit(), UnrepresentableNumericValueError);

            expect(ranCallbacks).toEqual([]);

            await database.engine.commit();

            return rolledBackFailure;
        });

        expect(decodeFailure.declaredDecode).toBe("number");
        expect(writesAndTransactionsOf(database).filter((statementText) => ["begin", "rollback", "commit"].includes(statementText))).toEqual(["begin", "rollback", "begin", "commit"]);
        expect(database.writeStatements().filter((statementText) => statementText.startsWith('insert into "notes"'))).toHaveLength(2);
        expect(ranCallbacks).toEqual(["after the commit that stood"]);
    });

    test("in a flush, the same decode failure rolls back to the flush's savepoint and propagates as itself: the transaction stays usable, and a later commit in it writes the row", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "first" }));
                database.reshapeAnswerToNextStatementContaining('insert into "notes"', (answer) => withCellReplaced(answer, 0, "c0", UNSAFE_INT8_TEXT));

                const rolledBackFailure = await FailureCapture.rejection(async () => await database.engine.commit(), UnrepresentableNumericValueError);

                expect(rolledBackFailure.declaredDecode).toBe("number");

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
            'release savepoint "voltis_savepoint_2"',
            "commit",
        ]);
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

describe("a commit's statements stay within the 65,535 parameters one statement can bind", () => {
    test.skipIf(slowTestsEnabled() === false)("a one-column array key binds one whole array per row, so 65,536 removals split and stand together", async () => {
        const transport = captureLogs();
        const storedRows = Array.from({ length: 65_536 }, (_, index) => ({ id: [index], body: "array key" }));
        const database = bindDatabase().hold("array_rows", storedRows);
        const repository = new ArrayRowRepository();

        await runInTestRequestScope(async () =>
        {
            const rows = await repository.all();

            for (const row of rows)
            {
                repository.remove(row);
            }

            await database.engine.commit();
            expect(rows.every((row) => database.engine.isTracked(row) === false)).toBe(true);
        });

        expect(parametersPerStatementOf(database)).toEqual([["begin", 0], ["delete", 65_535], ["delete", 1], ["commit", 0]]);
        const deletes = database.statements().filter((statement) => statement.text.startsWith('delete from "array_rows"'));

        expect(deletes.flatMap((statement) => statement.parameters)).toEqual(storedRows.map((row) => row.id));
        await log().flush();
        expect(transport.records().filter((record) => record.level === LogLevel.WARN)).toHaveLength(1);
    }, 20_000);

    test("257 new rows of a 255-column table bind exactly 65,535 parameters: one multi-row INSERT, sent alone", async () => {
        const database = bindDatabase();
        const repository = new WideRowRepository();

        await runInTestRequestScope(async () =>
        {
            stageWideRows(repository, 257);
            await database.engine.commit();
        });

        expect(parametersPerStatementOf(database)).toEqual([["insert", 65_535]]);
    });

    test("Regression: a 258th row passes the limit, so the lone multi-row INSERT is split in two, of 257 rows and one, run in the commit's own transaction, and every row is tracked from its own statement's answer", async () => {
        const database = bindDatabase();
        const repository = new WideRowRepository();

        const trackedAfterCommit = await runInTestRequestScope(async () =>
        {
            const madeRows = stageWideRows(repository, 258);

            await database.engine.commit();

            return madeRows.map((madeRow) => database.engine.isTracked(madeRow));
        });

        expect(parametersPerStatementOf(database)).toEqual([["begin", 0], ["insert", 65_535], ["insert", 255], ["commit", 0]]);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.key)).toEqual(Array.from({ length: 258 }, (_, index) => index + 1));
        expect(trackedAfterCommit.every((isTracked) => isTracked)).toBe(true);
    });

    test("rows past twice the limit go as three INSERTs, the first two full, every row in staging order", async () => {
        const database = bindDatabase();
        const repository = new WideRowRepository();

        await runInTestRequestScope(async () =>
        {
            stageWideRows(repository, 515);
            await database.engine.commit();
        });

        expect(parametersPerStatementOf(database)).toEqual([["begin", 0], ["insert", 65_535], ["insert", 65_535], ["insert", 255], ["commit", 0]]);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.key)).toEqual(Array.from({ length: 515 }, (_, index) => index + 1));
    });

    test("each row is counted at a parameter per column its table declares, not by the cells it sets: rows setting more columns than the first still fit their INSERTs", async () => {
        // The first row sets only its key, binding one parameter; the 299
        // after it set every column, binding 255 each. Counted by what
        // the first row sets, all 300 would go in one INSERT of 76,246.
        const database = bindDatabase();
        const repository = new DefaultedWideRowRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ id: 1 }));

            for (let rowNumber = 2; rowNumber <= 300; rowNumber += 1)
            {
                const cells = Object.fromEntries(WIDE_CELL_NAMES.map((cellName) => [cellName, `${cellName} of row ${rowNumber}`]));

                repository.stage(repository.make({ id: rowNumber, ...(cells as Record<WideCellName, string>) }));
            }

            await database.engine.commit();
        });

        // 257 rows go in the first INSERT: the key-only row and 256 full
        // ones, 1 + 256 × 255 parameters; the other 43 in the second.
        expect(parametersPerStatementOf(database)).toEqual([["begin", 0], ["insert", 65_281], ["insert", 10_965], ["commit", 0]]);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.key)).toEqual(Array.from({ length: 300 }, (_, index) => index + 1));
    });

    test("the split INSERTs stand or fall together: a failure in the second rolls the first back with it, nothing is applied, the writes stay staged, and the commit tried again writes every row", async () => {
        const database = bindDatabase();
        const repository = new WideRowRepository();

        await runInTestRequestScope(async () =>
        {
            const madeRows = stageWideRows(repository, 258);

            // Only the second statement, which holds one row, ends its
            // values list at its 255th parameter.
            database.failNextStatementContaining("$255) returning", checkViolation());

            const failure = await FailureCapture.rejection(async () => await database.engine.commit(), QueryExecutionError);

            expect(failure.sqlState).toBe("23514");
            expect(madeRows.some((madeRow) => database.engine.isTracked(madeRow))).toBe(false);

            await database.engine.commit();

            expect(madeRows.every((madeRow) => database.engine.isTracked(madeRow))).toBe(true);
        });

        expect(parametersPerStatementOf(database)).toEqual([
            ["begin", 0],
            ["insert", 65_535],
            ["insert", 255],
            ["rollback", 0],
            ["begin", 0],
            ["insert", 65_535],
            ["insert", 255],
            ["commit", 0],
        ]);
    });

    test("inside a transaction on the writes' connection, the split INSERTs run in the commit's flush, under its one savepoint", async () => {
        const database = bindDatabase();
        const repository = new WideRowRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                stageWideRows(repository, 258);
                await database.engine.commit();
            });
        });

        expect(parametersPerStatementOf(database)).toEqual([
            ["begin", 0],
            ["savepoint", 0],
            ["insert", 65_535],
            ["insert", 255],
            ["release", 0],
            ["commit", 0],
        ]);
    });

    test("4,095 removals over a 16-column key, the most one statement takes at a parameter per key column for each row: one DELETE of 65,520 parameters, sent alone", async () => {
        const database = bindDatabase().hold("ledger_entries", storedLedgerEntries(4_095));
        const repository = new LedgerEntryRepository();

        await runInTestRequestScope(async () =>
        {
            for (const ledgerEntry of await repository.all())
            {
                repository.remove(ledgerEntry);
            }

            await database.engine.commit();
        });

        expect(parametersPerStatementOf(database)).toEqual([["delete", 65_520]]);
    });

    test("Regression: a 4,096th removal would pass the limit, so the composite-key DELETE is split in two, of 4,095 rows and one, run in the commit's own transaction", async () => {
        const database = bindDatabase().hold("ledger_entries", storedLedgerEntries(4_096));
        const repository = new LedgerEntryRepository();

        const trackedAfterCommit = await runInTestRequestScope(async () =>
        {
            const loadedEntries = await repository.all();

            for (const ledgerEntry of loadedEntries)
            {
                repository.remove(ledgerEntry);
            }

            await database.engine.commit();

            return loadedEntries.filter((ledgerEntry) => database.engine.isTracked(ledgerEntry)).length;
        });

        expect(parametersPerStatementOf(database)).toEqual([["begin", 0], ["delete", 65_520], ["delete", 16], ["commit", 0]]);
        // Between them the two DELETEs name every removed row once, in
        // staging order: the second names the 4,096th row, not one the
        // first named already.
        expect(deletedLedgerEntryNumbersOf(database)).toEqual(Array.from({ length: 4_096 }, (_, index) => index + 1));
        expect(trackedAfterCommit).toBe(0);
    });

    test("each split DELETE's answer is checked against the rows it named: the first affecting 4,096 rows, one more than it named, fails the commit with CommitIntegrityError, rolled back, with nothing untracked and every removal still staged", async () => {
        const database = bindDatabase().hold("ledger_entries", storedLedgerEntries(4_096));
        const repository = new LedgerEntryRepository();

        const { refusal, trackedAfterRefusal, trackedAfterRetry } = await runInTestRequestScope(async () =>
        {
            const loadedEntries = await repository.all();

            for (const ledgerEntry of loadedEntries)
            {
                repository.remove(ledgerEntry);
            }

            // Only the first DELETE, which names 4,095 rows, binds a 65,520th
            // parameter.
            database.reshapeAnswerToNextStatementContaining("$65520)", (answer) => ({ ...answer, affectedCount: 4_096 }));

            const integrityRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);
            const trackedOnRefusal = loadedEntries.filter((ledgerEntry) => database.engine.isTracked(ledgerEntry)).length;

            await database.engine.commit();

            return {
                refusal: integrityRefusal,
                trackedAfterRefusal: trackedOnRefusal,
                trackedAfterRetry: loadedEntries.filter((ledgerEntry) => database.engine.isTracked(ledgerEntry)).length,
            };
        });

        expect([refusal.tableName, refusal.rolledBack]).toEqual(["ledger_entries", true]);
        expect(refusal.message).toContain("expected the DELETE to affect at most 4095 row(s), it affected 4096");
        expect(trackedAfterRefusal).toBe(4_096);
        expect(trackedAfterRetry).toBe(0);
        expect(parametersPerStatementOf(database)).toEqual([
            ["begin", 0],
            ["delete", 65_520],
            ["rollback", 0],
            ["begin", 0],
            ["delete", 65_520],
            ["delete", 16],
            ["commit", 0],
        ]);
    });

    test("a one-column key binds every key its DELETE names as one array, so a table's removals stay one statement of one parameter", async () => {
        const database = bindDatabase().hold("notes", [{ id: 2, body: "second" }, { id: 3, body: "third" }]);
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            for (const note of await repository.all())
            {
                repository.remove(note);
            }

            await database.engine.commit();
        });

        expect(parametersPerStatementOf(database)).toEqual([["delete", 1]]);
        expect(database.statements().at(-1)?.parameters).toEqual([[1, 2, 3]]);
    });

    test("past 65,535 removals too: a one-column key's DELETE is never split, its keys being one parameter", async () => {
        // Loading 65,536 notes passes the tracking warning's threshold,
        // so the case captures the one warning it logs.
        const transport = captureLogs();
        const database = bindDatabase().hold("notes", Array.from({ length: 65_535 }, (_, index) => ({ id: index + 2, body: `note ${index + 2}` })));
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            for (const note of await repository.all())
            {
                repository.remove(note);
            }

            await database.engine.commit();
        });

        expect(parametersPerStatementOf(database)).toEqual([["delete", 1]]);
        expect((database.statements().at(-1)?.parameters[0] as readonly number[]).length).toBe(65_536);

        await log().flush();

        expect(transport.records().filter((record) => record.level === LogLevel.WARN).map((record) => record.context)).toEqual([
            { trackedObjectCount: 10_001, threshold: 10_000 },
        ]);
    }, 20_000);
});
