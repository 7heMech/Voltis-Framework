import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveUnitOfWork } from "@voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { StageableRow } from "@voltis/modules/Database/Orm/Types/StageableRow";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";

/**
 * The 65,535 parameters one statement can bind, against a real
 * PostgreSQL server. Its wire protocol carries a statement's parameter
 * count in 16 bits, and the driver writes a larger count wrapped, so
 * the server refuses the Bind message of a statement binding more as a
 * protocol violation (SQLSTATE 08P01). So a commit keeps every
 * statement within the limit, splitting a table's INSERTs, and a
 * composite-key DELETE, into several inside one transaction, and the
 * query builder refuses an insert past it before any SQL.
 *
 * A statement trigger logs each INSERT and DELETE the tables run, with
 * the transaction it ran in, so a case can say how many statements a
 * commit sent and that they shared one transaction.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "bind_limit" });

type WideCellName = `cell${number}`;
type KeyPartName = `part${number}`;

/**
 * A table of 255 columns, its key and 254 text cells, so 257 new rows
 * bind exactly 65,535 parameters and a 258th row passes the limit.
 */
const WIDE_CELL_NAMES: readonly WideCellName[] = Array.from({ length: 254 }, (_, index): WideCellName => `cell${index + 1}`);
// Assigned rather than spread: a spread drops the cells' template-literal
// index signature from the declaration's type, and with it every cell.
const wideRows = table("voltis_live_bind_wide_rows", Object.assign(
    { id: integer().primaryKey() },
    Object.fromEntries(WIDE_CELL_NAMES.map((cellName) => [cellName, text()])) as Record<WideCellName, ReturnType<typeof text>>
));

/**
 * A table keyed by 16 columns, so a DELETE, which binds a value per key
 * column for each row, takes 4,095 rows within the limit and a 4,096th
 * row would pass it.
 */
const KEY_PART_NAMES: readonly KeyPartName[] = Array.from({ length: 16 }, (_, index): KeyPartName => `part${index + 1}`);
const ledgerEntries = table(
    "voltis_live_bind_ledger_entries",
    Object.assign(
        {},
        Object.fromEntries(KEY_PART_NAMES.map((partName) => [partName, integer()])) as Record<KeyPartName, ReturnType<typeof integer>>,
        { label: text() }
    ),
    { primaryKey: KEY_PART_NAMES }
);

/** One parameter per row, its name, for the builder's insert. */
const teams = table("voltis_live_bind_teams", { id: serial().primaryKey(), name: text() });

class WideRowRepository extends TableRepository<typeof wideRows>
{
    protected readonly table = wideRows;
}

class LedgerEntryRepository extends TableRepository<typeof ledgerEntries>
{
    protected readonly table = ledgerEntries;
}

/** One INSERT or DELETE a table ran, as its statement trigger logged it. */
type LoggedStatement = {
    readonly tableName: string;
    readonly operation: string;
    readonly transactionId: string;
};

const boundUnitsOfWork: LiveUnitOfWork[] = [];
const openedConnections: DriverConnection[] = [];

/** A unit of work under the case's own application name, released after the case. */
function bindUnitOfWork(applicationName: string): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: applicationName, withEncryption: false });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

/** A connection of the module's own driver, closed after the case. */
async function openConnection(applicationName: string): Promise<DriverConnection>
{
    const connection = await harness.openConnection({ applicationName: applicationName });

    openedConnections.push(connection);

    return connection;
}

/**
 * A select binding `count` integers, each its own parameter, which the
 * server answers with how many it read: an array constructor takes any
 * number of elements, where a function call takes at most 100.
 */
function selectCountingParameters(count: number): CompiledStatement
{
    const placeholders = Array.from({ length: count }, (_, index) => `$${index + 1}::int`).join(", ");

    return {
        text: `select cardinality(array[${placeholders}]) as bound`,
        parameters: Array.from({ length: count }, (_, index) => index + 1),
    };
}

/** Stages `count` new wide rows, keyed 1 to `count`, every column given a value, and hands them back in staging order. */
function stageWideRows(repository: WideRowRepository, count: number): readonly StageableRow<typeof wideRows>[]
{
    return Array.from({ length: count }, (_, index) =>
    {
        const cells = Object.fromEntries(WIDE_CELL_NAMES.map((cellName) => [cellName, `${cellName} of row ${index + 1}`]));
        const wideRow = repository.make({ id: index + 1, ...(cells as Record<WideCellName, string>) });

        repository.stage(wideRow);

        return wideRow;
    });
}

/** The INSERTs and DELETEs the tables ran, in the order they ran. */
async function loggedStatements(): Promise<readonly LoggedStatement[]>
{
    const result = await harness.adminExecute(
        "select table_name, operation, transaction_id::text as transaction_id from voltis_live_bind_statements order by id"
    );

    return result.rows.map((row) => ({
        tableName: String(row["table_name"]),
        operation: String(row["operation"]),
        transactionId: String(row["transaction_id"]),
    }));
}

/** How many rows a table holds. */
async function storedRowCount(tableName: string): Promise<number>
{
    return Number((await harness.adminExecute(`select count(*) as stored from ${tableName}`)).rows[0]?.["stored"]);
}

/** The distinct transactions the logged statements ran in. */
function transactionsOf(statements: readonly LoggedStatement[]): readonly string[]
{
    return [...new Set(statements.map((statement) => statement.transactionId))];
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();

    const wideCellColumns = WIDE_CELL_NAMES.map((cellName) => `${cellName} text not null`).join(", ");
    const keyPartColumns = KEY_PART_NAMES.map((partName) => `${partName} integer not null`).join(", ");

    await harness.adminExecuteRaw(`
        create table voltis_live_bind_wide_rows (id integer primary key, ${wideCellColumns});
        create table voltis_live_bind_ledger_entries (${keyPartColumns}, label text not null, primary key (${KEY_PART_NAMES.join(", ")}));
        create table voltis_live_bind_teams (id serial primary key, name text not null);
        create table voltis_live_bind_statements (
            id bigserial primary key,
            table_name text not null,
            operation text not null,
            transaction_id xid8 not null
        );
        create function voltis_live_bind_log_statement() returns trigger language plpgsql as $$
        begin
            insert into ${harness.schemaName}.voltis_live_bind_statements (table_name, operation, transaction_id)
            values (tg_table_name, tg_op, pg_current_xact_id());
            return null;
        end
        $$;
        create trigger voltis_live_bind_wide_rows_logged after insert or delete on voltis_live_bind_wide_rows
            for each statement execute function voltis_live_bind_log_statement();
        create trigger voltis_live_bind_ledger_entries_logged after insert or delete on voltis_live_bind_ledger_entries
            for each statement execute function voltis_live_bind_log_statement();
        create trigger voltis_live_bind_teams_logged after insert or delete on voltis_live_bind_teams
            for each statement execute function voltis_live_bind_log_statement();
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(
        "truncate voltis_live_bind_wide_rows, voltis_live_bind_ledger_entries, voltis_live_bind_teams, voltis_live_bind_statements restart identity"
    );
});

afterEach(async () => {
    for (const connection of openedConnections.splice(0))
    {
        await connection.close();
    }

    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }
});

afterAll(async () => {
    await harness.stop();
});

describe("what the server answers a statement past 65,535 parameters", () => {
    liveTest("65,535 parameters, the most a 16-bit count holds, all reach the server", async () => {
        const connection = await openConnection("voltis-live-bind-at-limit");

        expect((await connection.execute(selectCountingParameters(65_535))).rows).toEqual([{ bound: 65_535 }]);
    });

    liveTest.each<[number, string]>([
        [65_536, "bind message supplies 0 parameters, but prepared statement \"\" requires 65536"],
        [70_000, "bind message has 4464 parameter formats but 0 parameters"],
    ])("%i parameters reach the server with their count wrapped, which it refuses as a protocol violation, SQLSTATE 08P01, leaving the connection able to answer", async (parameterCount, serverMessage) => {
        const connection = await openConnection("voltis-live-bind-past-limit");
        const failure = await FailureCapture.rejection(async () => await connection.execute(selectCountingParameters(parameterCount)), Error);
        const serverError = failure.cause as { readonly code?: unknown; readonly severity?: unknown; readonly message?: unknown };

        expect([serverError.code, serverError.severity, serverError.message]).toEqual(["08P01", "ERROR", serverMessage]);
        expect((await connection.execute({ text: "select 1 as answering", parameters: [] })).rows).toEqual([{ answering: 1 }]);
    });
});

describe("a commit's statements against the limit", () => {
    liveTest("257 new rows of a 255-column table bind exactly 65,535 parameters: one INSERT, which the server takes whole", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-bind-commit-at-limit");
        const repository = new WideRowRepository();

        await unitOfWork.inRequest(async () =>
        {
            stageWideRows(repository, 257);
            await unitOfWork.engine.commit();
        });

        expect((await loggedStatements()).map((statement) => statement.operation)).toEqual(["INSERT"]);
        expect(await storedRowCount("voltis_live_bind_wide_rows")).toBe(257);
    });

    liveTest("Regression: 258 rows pass the limit, so the commit writes every row in two INSERTs inside one transaction of its own, and tracks each row from its own statement's answer", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-bind-commit-split");
        const repository = new WideRowRepository();

        const storedCells = await unitOfWork.inRequest(async () =>
        {
            const madeRows = stageWideRows(repository, 258);

            await unitOfWork.engine.commit();

            return [madeRows[0], madeRows[257]].map((madeRow) => (madeRow === undefined ? null : repository.persisted(madeRow).cell254));
        });

        const statements = await loggedStatements();

        expect(statements.map((statement) => statement.operation)).toEqual(["INSERT", "INSERT"]);
        expect(transactionsOf(statements)).toHaveLength(1);
        expect(await storedRowCount("voltis_live_bind_wide_rows")).toBe(258);
        expect(storedCells).toEqual(["cell254 of row 1", "cell254 of row 258"]);
    }, 20_000);

    liveTest("Regression: 4,096 removals over a 16-column key would pass the limit, so the commit deletes every row in two DELETEs inside one transaction of its own", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-bind-delete-split");
        const repository = new LedgerEntryRepository();
        const zeroKeyParts = KEY_PART_NAMES.slice(1).map(() => "0").join(", ");

        await harness.adminExecuteRaw(
            `insert into voltis_live_bind_ledger_entries select n, ${zeroKeyParts}, 'entry ' || n from generate_series(1, 4096) as n`
        );
        await harness.adminExecuteRaw("truncate voltis_live_bind_statements restart identity");

        await unitOfWork.inRequest(async () =>
        {
            for (const ledgerEntry of await repository.all())
            {
                repository.remove(ledgerEntry);
            }

            await unitOfWork.engine.commit();
        });

        const statements = await loggedStatements();

        expect(statements.map((statement) => statement.operation)).toEqual(["DELETE", "DELETE"]);
        expect(transactionsOf(statements)).toHaveLength(1);
        expect(await storedRowCount("voltis_live_bind_ledger_entries")).toBe(0);
    }, 20_000);
});

describe("the query builder's insert against the limit", () => {
    liveTest("an insert binding exactly 65,535 parameters writes every row in one statement", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-bind-builder-at-limit");
        const rows = Array.from({ length: 65_535 }, (_, index) => ({ name: `team ${index + 1}` }));

        expect(await unitOfWork.connection().insert(teams).values(rows).execute()).toBe(65_535);
        expect((await loggedStatements()).map((statement) => statement.operation)).toEqual(["INSERT"]);
    });

    liveTest("Regression: one parameter more is refused with QueryBuildError before any SQL: no statement runs, and no pooled connection is given up as lost", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-bind-builder-past-limit");
        const connection = unitOfWork.connection();
        const rows = Array.from({ length: 65_536 }, (_, index) => ({ name: `team ${index + 1}` }));

        const refusal = await FailureCapture.rejection(async () => await connection.insert(teams).values(rows).execute(), QueryBuildError);

        expect(refusal.message).toContain("the statement binds 65536 parameters, more than the 65535 one PostgreSQL statement can carry");
        expect(await loggedStatements()).toEqual([]);
        expect(await storedRowCount("voltis_live_bind_teams")).toBe(0);
        expect(connection.stats().write.evictedTotal).toBe(0);
    });
});
