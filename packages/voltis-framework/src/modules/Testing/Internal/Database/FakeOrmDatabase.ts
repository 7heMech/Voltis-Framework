import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import {
    resetGlobalDatabaseManager,
    setGlobalDatabaseManager,
} from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import {
    resetGlobalUnitOfWorkEngine,
    setGlobalUnitOfWorkEngine,
} from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import type { DatabaseConfigShape, DatabaseOrmConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

export type FakeOrmDatabaseOptions = {
    /** Gives the `primary` connection a replica, so a test can see which side a read takes. */
    readonly withReadReplica?: boolean;

    /** The `database.orm` settings the unit of work runs under; the defaults when absent. */
    readonly orm?: DatabaseOrmConfig;

    /** Whether the unit of work runs as in production; `false` when absent. */
    readonly isProductionEnvironment?: boolean;

    /**
     * The encryption manager an encrypted column's cells are encrypted
     * and decrypted with; without one, a statement over such a column
     * fails at the execution boundary, as in an app without encryption.
     */
    readonly encryptionManager?: EncryptionManager;
};

/** One statement a fake connection ran, with the side of the connection it ran on. */
export type FakeOrmStatement = {
    readonly side: ConnectionSide;
    readonly text: string;
    readonly parameters: readonly unknown[];
};

/** One row an INSERT sent, by column, and the key the fake gave it. */
export type FakeOrmInsertedRow = {
    readonly tableName: string;
    readonly cells: ReadonlyMap<string, DatabaseValue>;
    readonly key: DatabaseValue;
};

/** A fake connection, with the side it was opened for — never the resolved target, which carries the password. */
type OpenedConnection = {
    readonly connection: FakeDriverConnection;
    readonly side: ConnectionSide;
};

type ScriptedFailure = {
    readonly textFragment: string;
    readonly error: Error;

    /** Whether the failure is spent by the first statement it rejects. */
    readonly rejectsOnce: boolean;
};

/** Statements a test made answer no rows, as a stale UPDATE or a row gone before its select does. */
type ScriptedEmptyAnswer = {
    readonly textFragment: string;

    /** Whether the empty answer is spent by the first statement it answers. */
    readonly answersOnce: boolean;
};

type FakeAnswer = {
    readonly rows: readonly DatabaseRow[];
    readonly affectedCount: number;
    readonly columnNames: readonly string[];
};

/** One `"table"."column" as "alias"` entry of a projection or a RETURNING list. */
type ProjectedColumn = {
    readonly column: string;
    readonly alias: string;
};

/**
 * A fake-driver database for the ORM suites: a `DatabaseManager` and a
 * unit-of-work engine bound to their global slots, answering the
 * statements a repository sends from the rows the test says each table
 * holds, keyed by column name as the database stores them.
 *
 * - A select from a held table returns the rows found by its first
 *   comparison of a column with one bound value (`= $n`), a bound list
 *   (`= any($n)`), or — a keyset walk's next page — one bound value it
 *   must exceed (`> $n`), or every row the table holds when it has none,
 *   in the order they were held, up to its `limit`, under the aliases
 *   the statement projects. It evaluates nothing else — further
 *   conditions, the soft-delete filter, ordering — so a suite holds its
 *   rows in key order, pins the rest by the statement text, and leaves
 *   to the live tier what Postgres makes of them.
 * - An INSERT … RETURNING gives each row the `id` it sent, or else the
 *   next number of the fake's one key sequence, holds the row so a
 *   later select finds it, and returns it the same way; a returned
 *   column the INSERT neither sent nor generated is `null`. With an
 *   `on conflict ("…") do …` clause, a row whose conflict columns hold
 *   what a held row's do is not inserted: `do nothing` returns nothing
 *   for it, and `do update` the held row as it was.
 * - An UPDATE answers one affected row and a DELETE none; neither
 *   changes what the tables hold.
 * - A statement whose text contains a fragment the test failed rejects
 *   with that error instead, and one containing a fragment the test
 *   emptied answers no rows and no affected row — every such statement,
 *   or only the next.
 *
 * Tables are the unqualified ones the test schemas declare.
 */
export class FakeOrmDatabase
{
    public readonly manager: DatabaseManager;
    public readonly engine: UnitOfWorkEngine;

    private readonly heldRows: Map<string, DatabaseRow[]> = new Map();
    private readonly insertedRows: FakeOrmInsertedRow[] = [];
    private readonly failures: ScriptedFailure[] = [];
    private readonly emptyAnswers: ScriptedEmptyAnswer[] = [];
    private readonly openedConnections: OpenedConnection[] = [];
    private lastKey: number;

    private constructor(options: FakeOrmDatabaseOptions, firstKey: number)
    {
        this.lastKey = firstKey - 1;

        const driver = new FakeDriver({
            configureNewConnection: (connection, target) =>
            {
                // Every statement contains the empty fragment, so this one
                // rule answers them all.
                connection.scriptComputedResultFor("", (statement) => this.answer(statement));
                this.openedConnections.push({ connection: connection, side: target.side });
            },
        });
        const container = createTestServiceContainer();

        container.registerFrameworkRequestScopedFactory(
            DatabaseRequestState,
            () => new DatabaseRequestState(),
            "DatabaseRequestState"
        );

        if (options.encryptionManager !== undefined)
        {
            container.registerFrameworkSingleton(EncryptionManager as never, options.encryptionManager as never, "EncryptionManager");
        }

        this.manager = new DatabaseManager(
            FakeOrmDatabase.buildConfig(options),
            container,
            "voltis-orm-tests",
            driver,
            makePaginationSettings()
        );
        this.engine = new UnitOfWorkEngine(
            UnitOfWorkSettings.fromConfig(options.orm, undefined, options.isProductionEnvironment ?? false),
            container
        );
    }

    /**
     * Builds the fake and binds its manager and engine to their global
     * slots. The test logger is bootstrapped too, unless a test installed
     * its own: the manager logs its shutdown, and the unit of work its
     * request-end report.
     */
    public static bind(options: FakeOrmDatabaseOptions = {}, firstKey: number = 101): FakeOrmDatabase
    {
        ensureTestLoggerBootstrapped();

        const database = new FakeOrmDatabase(options, firstKey);

        setGlobalDatabaseManager(database.manager);
        setGlobalUnitOfWorkEngine(database.engine);

        return database;
    }

    /** Shuts the manager down, idempotently, and clears both global slots. */
    public async release(): Promise<void>
    {
        await this.manager.shutdown();
        resetGlobalUnitOfWorkEngine();
        resetGlobalDatabaseManager();
    }

    /** The rows `tableName` holds, beside any it already holds, keyed by column name. */
    public hold(tableName: string, rows: readonly DatabaseRow[]): this
    {
        this.heldRows.set(tableName, [...(this.heldRows.get(tableName) ?? []), ...rows]);

        return this;
    }

    /** Makes every later statement whose text contains `textFragment` reject with `error`. */
    public failStatementsContaining(textFragment: string, error: Error): this
    {
        this.failures.push({ textFragment: textFragment, error: error, rejectsOnce: false });

        return this;
    }

    /** Makes the next statement whose text contains `textFragment` reject with `error`; later ones answer as before. */
    public failNextStatementContaining(textFragment: string, error: Error): this
    {
        this.failures.push({ textFragment: textFragment, error: error, rejectsOnce: true });

        return this;
    }

    /**
     * Makes every later statement whose text contains `textFragment`
     * answer no rows and no affected row: an UPDATE whose row moved on,
     * or a select whose row went.
     */
    public answerNoRowsToStatementsContaining(textFragment: string): this
    {
        this.emptyAnswers.push({ textFragment: textFragment, answersOnce: false });

        return this;
    }

    /** Makes the next statement whose text contains `textFragment` answer no rows and no affected row; later ones answer as before. */
    public answerNoRowsToNextStatementContaining(textFragment: string): this
    {
        this.emptyAnswers.push({ textFragment: textFragment, answersOnce: true });

        return this;
    }

    /** Every row the INSERTs sent, in the order the fake answered them. */
    public insertedRowsSoFar(): readonly FakeOrmInsertedRow[]
    {
        return [...this.insertedRows];
    }

    /** Every statement run on any connection, grouped by connection in the order they opened. */
    public statements(): readonly FakeOrmStatement[]
    {
        return this.openedConnections.flatMap((opened) => opened.connection.executedStatements.map((statement) => ({
            side: opened.side,
            text: statement.text,
            parameters: statement.parameters,
        })));
    }

    /** The INSERT, UPDATE and DELETE statements alone, by their text. */
    public writeStatements(): readonly string[]
    {
        return this.statements()
            .map((statement) => statement.text)
            .filter((statementText) => /^(insert|update|delete)\b/.test(statementText));
    }

    private answer(statement: CompiledStatement): FakeAnswer
    {
        const failure = this.failures.find((scripted) => statement.text.includes(scripted.textFragment));

        if (failure !== undefined)
        {
            if (failure.rejectsOnce)
            {
                this.failures.splice(this.failures.indexOf(failure), 1);
            }

            throw failure.error;
        }

        const emptyAnswer = this.emptyAnswers.find((scripted) => statement.text.includes(scripted.textFragment));

        if (emptyAnswer !== undefined)
        {
            if (emptyAnswer.answersOnce)
            {
                this.emptyAnswers.splice(this.emptyAnswers.indexOf(emptyAnswer), 1);
            }

            return { rows: [], affectedCount: 0, columnNames: [] };
        }

        if (statement.text.startsWith("insert into "))
        {
            return this.answerInsert(statement);
        }

        const selectedTable = /^select "([^"]+)"\./.exec(statement.text)?.[1];
        const tableRows = selectedTable === undefined ? undefined : this.heldRows.get(selectedTable);

        if (selectedTable !== undefined && tableRows !== undefined)
        {
            return FakeOrmDatabase.answerSelect(selectedTable, tableRows, statement);
        }

        return { rows: [], affectedCount: statement.text.startsWith("update ") ? 1 : 0, columnNames: [] };
    }

    private answerInsert(statement: CompiledStatement): FakeAnswer
    {
        const [, tableName = "", columnList = ""] = /^insert into "([^"]+)" \(([^)]*)\)/.exec(statement.text) ?? [];
        const sentColumns = columnList.split(", ").map((quotedColumn) => quotedColumn.replaceAll("\"", ""));
        const returnedColumns = FakeOrmDatabase.projectedColumns(statement.text.split(" returning ")[1] ?? "");
        const [, conflictColumnList = null, conflictAction = null] = / on conflict \(([^)]*)\) do (nothing|update)/.exec(statement.text) ?? [];
        const conflictColumns = conflictColumnList === null
            ? []
            : conflictColumnList.split(", ").map((quotedColumn) => quotedColumn.replaceAll("\"", ""));
        const answeredRows: DatabaseRow[] = [];

        for (const rowPlaceholders of FakeOrmDatabase.valuesTuplesOf(statement.text))
        {
            // A `default` in a row sends nothing for its column.
            const cells = new Map(sentColumns.flatMap((column, offset): [string, DatabaseValue][] =>
            {
                const placeholderNumber = /^\$(\d+)$/.exec(rowPlaceholders[offset] ?? "")?.[1];

                return placeholderNumber === undefined ? [] : [[column, statement.parameters[Number(placeholderNumber) - 1] as DatabaseValue]];
            }));
            const conflictingRow = conflictColumns.length === 0
                ? undefined
                : (this.heldRows.get(tableName) ?? []).find((heldRow) =>
                    conflictColumns.every((column) => String(heldRow[column]) === String(cells.get(column)))
                );

            if (conflictingRow !== undefined)
            {
                if (conflictAction === "update")
                {
                    answeredRows.push(FakeOrmDatabase.project(conflictingRow, returnedColumns));
                }

                continue;
            }

            const key = cells.get("id") ?? (this.lastKey += 1);
            const storedRow: DatabaseRow = { ...Object.fromEntries(cells), id: key };

            this.hold(tableName, [storedRow]);
            this.insertedRows.push({ tableName: tableName, cells: cells, key: key });
            answeredRows.push(FakeOrmDatabase.project(storedRow, returnedColumns));
        }

        return {
            rows: returnedColumns.length === 0 ? [] : answeredRows,
            affectedCount: answeredRows.length,
            columnNames: returnedColumns.map((returnedColumn) => returnedColumn.alias),
        };
    }

    /**
     * The placeholders of each row an INSERT's `values` clause lists, in
     * order: `$n`, or `default` for a column the row leaves out.
     */
    private static valuesTuplesOf(statementText: string): readonly (readonly string[])[]
    {
        const valuesClause = statementText.split(" values ")[1]?.split(/ on conflict | returning /)[0] ?? "";

        return [...valuesClause.matchAll(/\(([^)]*)\)/g)].map((tuple) => (tuple[1] ?? "").split(", "));
    }

    private static answerSelect(tableName: string, tableRows: readonly DatabaseRow[], statement: CompiledStatement): FakeAnswer
    {
        const [projection = ""] = statement.text.split(" from ");
        const projectedColumns = FakeOrmDatabase.projectedColumns(projection);
        const foundRows = FakeOrmDatabase.withinLimit(FakeOrmDatabase.rowsFoundByFirstCondition(tableName, tableRows, statement), statement);

        return {
            rows: foundRows.map((row) => FakeOrmDatabase.project(row, projectedColumns)),
            affectedCount: foundRows.length,
            columnNames: projectedColumns.map((projectedColumn) => projectedColumn.alias),
        };
    }

    /**
     * The rows the statement's first comparison of one of the table's
     * columns with a bound value or a bound list finds; every row when
     * its condition has none. Values compare by their text, as a key
     * read as a string meets the same key bound as a number.
     */
    private static rowsFoundByFirstCondition(
        tableName: string,
        tableRows: readonly DatabaseRow[],
        statement: CompiledStatement
    ): readonly DatabaseRow[]
    {
        const quotedTable = tableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const condition = new RegExp(` where .*?"${quotedTable}"\\."([^"]+)" (=|>) (?:any\\()?\\$(\\d+)`).exec(statement.text);

        if (condition === null)
        {
            return tableRows;
        }

        const [, column = "", comparison = "=", placeholderNumber = "0"] = condition;
        const boundValue = statement.parameters[Number(placeholderNumber) - 1];

        if (comparison === ">")
        {
            return tableRows.filter((row) => FakeOrmDatabase.exceeds(row[column] as DatabaseValue, boundValue as DatabaseValue));
        }

        const soughtValues = (Array.isArray(boundValue) ? boundValue : [boundValue]).map((value) => String(value));

        return tableRows.filter((row) => soughtValues.includes(String(row[column])));
    }

    /** Whether a cell exceeds a bound value: as numbers when both read as numbers, as text otherwise. */
    private static exceeds(cell: DatabaseValue, boundValue: DatabaseValue): boolean
    {
        const cellNumber = Number(cell);
        const boundNumber = Number(boundValue);

        return Number.isNaN(cellNumber) || Number.isNaN(boundNumber) ? String(cell) > String(boundValue) : cellNumber > boundNumber;
    }

    /** The rows a statement's trailing `limit $n` keeps, or every row without one. */
    private static withinLimit(rows: readonly DatabaseRow[], statement: CompiledStatement): readonly DatabaseRow[]
    {
        const placeholderNumber = / limit \$(\d+)$/.exec(statement.text)?.[1];

        return placeholderNumber === undefined ? rows : rows.slice(0, Number(statement.parameters[Number(placeholderNumber) - 1]));
    }

    private static projectedColumns(projectionText: string): readonly ProjectedColumn[]
    {
        return [...projectionText.matchAll(/"[^"]+"\."([^"]+)" as "([^"]+)"/g)].map((match) => ({
            column: match[1] ?? "",
            alias: match[2] ?? "",
        }));
    }

    private static project(row: DatabaseRow, projectedColumns: readonly ProjectedColumn[]): DatabaseRow
    {
        return Object.fromEntries(projectedColumns.map(({ column, alias }) => [alias, row[column] ?? null]));
    }

    private static buildConfig(options: FakeOrmDatabaseOptions): DatabaseConfigShape
    {
        return {
            default: "primary",
            bootCheck: "off",
            connections: {
                primary: {
                    driver: "postgres",
                    host: "primary.internal",
                    database: "app_db",
                    username: "app_user",
                    ...(options.withReadReplica === true ? { read: { host: "replica.internal" } } : {}),
                },
            },
        };
    }
}
