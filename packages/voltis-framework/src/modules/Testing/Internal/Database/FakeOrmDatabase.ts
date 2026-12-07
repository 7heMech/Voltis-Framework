import { DecodedServerText } from "@voltis/modules/Database/Drivers/DecodedServerText";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { DatabaseConnectionConfig, DatabaseOrmConfig, DatabaseTransactionsConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";

export type FakeOrmDatabaseOptions = {
    /** Gives the `primary` connection a replica, so a test can see which side a read takes. */
    readonly withReadReplica?: boolean;

    /** The `database.orm` settings the unit of work runs under; the defaults when absent. */
    readonly orm?: DatabaseOrmConfig;

    /**
     * The `database.transactions` settings: the retries a commit's own
     * transaction makes, and what a failing after-commit callback does.
     * The defaults when absent: no retries, and a failure logged.
     */
    readonly transactions?: DatabaseTransactionsConfig;

    /** Named connections beside `primary`, for the tables that name one. */
    readonly extraConnections?: Readonly<Record<string, DatabaseConnectionConfig>>;

    /** Whether the unit of work runs as in production; `false` when absent. */
    readonly isProductionEnvironment?: boolean;

    /**
     * Registers the listeners the unit of work's commits deliver to, on
     * a dispatcher of the suite's own that nothing binds to the `Events`
     * facade; without it, every event a commit releases reaches nobody.
     */
    readonly registerListeners?: (events: EventRegistrar) => void;

    /**
     * The encryption manager an encrypted column's cells are encrypted
     * and decrypted with; without one, a statement over such a column
     * fails at the execution boundary, as in an app without encryption.
     */
    readonly encryptionManager?: EncryptionManager;

    /**
     * How long every statement takes, as a network round trip would, so
     * a test can settle a transaction while a statement it started is
     * still in flight; `0` when absent.
     */
    readonly executeLatencyMs?: number;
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

type ScriptedFailure = {
    readonly textFragment: string;
    readonly error: Error;

    /** Whether the failure is spent by the first statement it rejects. */
    readonly rejectsOnce: boolean;
};

/** Something a test does while one statement is answered, before its rows are handed back. */
type ScriptedAction = {
    readonly textFragment: string;
    readonly action: () => void;
};

/** A statement a test holds once it is sent, until the test releases it. */
type ScriptedHold = {
    readonly textFragment: string;
    readonly reached: PromiseWithResolvers<void>;
    readonly released: PromiseWithResolvers<void>;
};

/**
 * The hold on the next statement a fragment matches: `reached` settles
 * once that statement is sent and held, and `release()` lets it be
 * answered as it would have been.
 */
export type FakeOrmStatementHold = {
    readonly reached: Promise<void>;
    readonly release: () => void;
};

/** Statements a test made answer no rows, as a stale UPDATE or a row gone before its select does. */
type ScriptedEmptyAnswer = {
    readonly textFragment: string;

    /** Whether the empty answer is spent by the first statement it answers. */
    readonly answersOnce: boolean;
};

/** What the fake answers a statement: its rows, its affected count and the names of its columns. */
export type FakeOrmAnswer = {
    readonly rows: readonly DatabaseRow[];
    readonly affectedCount: number;
    readonly columnNames: readonly string[];
};

/** A statement whose answer a test reshapes, from the one the fake would have given. */
type ScriptedReshape = {
    readonly textFragment: string;
    readonly reshape: (answer: FakeOrmAnswer) => FakeOrmAnswer;
};

/**
 * One entry of a projection or a RETURNING list: a column read as it is
 * held (`"table"."column" as "alias"`), or whether it is null
 * (`"table"."column" is null as "alias"`, or `is not null`).
 */
type ProjectedColumn = {
    readonly column: string;
    readonly alias: string;
    readonly reading: "value" | "is-null" | "is-not-null";
};

/**
 * The ORM suites' layer over `FakeDatabase`: a `DatabaseManager` and a
 * unit-of-work engine bound to their global slots, answering the
 * statements a repository sends from the rows the test says each table
 * holds, keyed by column name as the database stores them.
 *
 * - A select from a held table returns the rows found by its first
 *   comparison of a column with one bound value (`= $n`), a bound list
 *   (`= any($n)`), or — a keyset walk's next page — one bound value it
 *   must exceed (`> $n`), or every row the table holds when it has none,
 *   in the order they were held, up to its `limit`, under the aliases
 *   the statement projects, a column projected with `is null` or
 *   `is not null` answering that test of its cell. It evaluates nothing
 *   else — further
 *   conditions, the soft-delete filter, ordering — so a suite holds its
 *   rows in key order, pins the rest by the statement text, and leaves
 *   to the live tier what Postgres makes of them.
 * - A `count(*)` answers the number of rows such a select would find —
 *   by its own first comparison when it counts the table itself, or by
 *   the statement it wraps, up to that statement's limit — as the text
 *   Postgres sends an `int8` as; an `exists (…)` or `not exists (…)`
 *   answers whether its select finds a row, the same way.
 * - An INSERT … RETURNING gives each row the `id` it sent, or else the
 *   next number of the fake's one key sequence, holds the row so a
 *   later select finds it, and returns it the same way; a value
 *   written `now() + $n::interval`, as an expiry is, is the clock's time
 *   plus that interval, and a returned column the INSERT neither sent
 *   nor generated is `null`. With an
 *   `on conflict ("…") do …` clause, a row whose conflict columns hold
 *   what a held row's do is not inserted: `do nothing` returns nothing
 *   for it, and `do update` the held row as it was.
 * - An UPDATE answers one affected row and a DELETE none; neither
 *   changes what the tables hold.
 * - A statement whose text contains a fragment the test failed rejects
 *   with that error instead, and one containing a fragment the test
 *   emptied answers no rows and no affected row — every such statement,
 *   or only the next.
 * - The next statement whose text contains a fragment the test gave an
 *   action runs that action first, while it is answered, then answers as
 *   it would have: a request scope that ends while the statement runs.
 * - The next statement whose text contains a fragment the test gave a
 *   reshape answers what the reshape makes of the answer the fake would
 *   have given: an INSERT's rows out of order, say, or an UPDATE that
 *   affected two rows.
 * - Every connection the fake has opened can be made to die, as the
 *   server ending its sessions would.
 *
 * Tables are the unqualified ones the test schemas declare.
 */
export class FakeOrmDatabase
{
    public readonly manager: DatabaseManager;
    public readonly engine: UnitOfWorkEngine;

    /**
     * The container the fake's manager and its listener classes resolve
     * from, for a suite that binds a listener's dependencies.
     */
    public readonly container: ServiceContainer;

    private readonly database: FakeDatabase;
    private readonly heldRows: Map<string, DatabaseRow[]> = new Map();
    private readonly insertedRows: FakeOrmInsertedRow[] = [];
    private readonly failures: ScriptedFailure[] = [];
    private readonly emptyAnswers: ScriptedEmptyAnswer[] = [];
    private readonly actions: ScriptedAction[] = [];
    private readonly reshapes: ScriptedReshape[] = [];
    private readonly pendingHolds: ScriptedHold[] = [];
    private readonly everyHold: ScriptedHold[] = [];
    private lastKey: number;

    private constructor(options: FakeOrmDatabaseOptions, firstKey: number)
    {
        const databaseConfig = {
            ...(options.orm === undefined ? {} : { orm: options.orm }),
            ...(options.transactions === undefined ? {} : { transactions: options.transactions }),
        };

        this.lastKey = firstKey - 1;
        this.database = FakeDatabase.bind({
            ...(options.withReadReplica === undefined ? {} : { withReadReplica: options.withReadReplica }),
            ...(Object.keys(databaseConfig).length === 0 ? {} : { databaseConfig: databaseConfig }),
            ...(options.extraConnections === undefined ? {} : { extraConnections: options.extraConnections }),
            ...(options.encryptionManager === undefined ? {} : { encryptionManager: options.encryptionManager }),
            ...(options.isProductionEnvironment === undefined ? {} : { isProductionEnvironment: options.isProductionEnvironment }),
            ...(options.registerListeners === undefined ? {} : { registerListeners: options.registerListeners }),
            ...(options.executeLatencyMs === undefined ? {} : { connectionOptions: { executeLatencyMs: options.executeLatencyMs } }),
            fallbackApplicationName: "voltis-orm-tests",
            withUnitOfWork: true,
        });
        this.database.answerUnmatchedStatementsWith((statement) => this.answer(statement));
        this.database.prepareEachConnection((connection) =>
        {
            connection.scriptHold((statement) => this.holdFor(statement));
        });
        this.manager = this.database.manager;
        this.engine = this.database.engine;
        this.container = this.database.container;
    }

    /**
     * Builds the fake and binds its manager and engine to their global
     * slots. The test logger is bootstrapped too, unless a test installed
     * its own: the manager logs its shutdown, and the unit of work its
     * request-end report.
     */
    public static bind(options: FakeOrmDatabaseOptions = {}, firstKey: number = 101): FakeOrmDatabase
    {
        return new FakeOrmDatabase(options, firstKey);
    }

    /** The failure a test scripts onto a statement to lose its connection. */
    public static lostConnectionFailure(): ConnectionLostError
    {
        return new ConnectionLostError("the fake database", "the connection dropped");
    }

    /** Shuts the manager down, idempotently, and clears both global slots. */
    public async release(): Promise<void>
    {
        for (const hold of this.everyHold)
        {
            hold.released.resolve();
        }

        await this.database.release();
    }

    /** The rows `tableName` holds, beside any it already holds, keyed by column name. */
    public hold(tableName: string, rows: readonly DatabaseRow[]): this
    {
        this.heldRows.set(tableName, [...(this.heldRows.get(tableName) ?? []), ...rows]);

        return this;
    }

    /**
     * Replaces the rows `tableName` holds with `rows`: a row changed or
     * gone from the database, which the fake's own UPDATE and DELETE
     * never do to what it holds.
     */
    public replaceHeldRows(tableName: string, rows: readonly DatabaseRow[]): this
    {
        this.heldRows.set(tableName, [...rows]);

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

    /**
     * Runs `action` while the next statement whose text contains
     * `textFragment` is answered, before its rows are handed back — a
     * request scope ended while the statement runs, say. Spent by that
     * statement, which then answers as it would have.
     */
    public whileAnsweringNextStatementContaining(textFragment: string, action: () => void): this
    {
        this.actions.push({ textFragment: textFragment, action: action });

        return this;
    }

    /**
     * Holds the next statement whose text contains `textFragment` once it
     * is sent, before it is answered, until the test releases it — a
     * statement blocked on a row lock, say, while other work runs beside
     * it. It then answers as it would have. A hold still open when the
     * fake is released is released with it.
     */
    public holdNextStatementContaining(textFragment: string): FakeOrmStatementHold
    {
        const hold: ScriptedHold = { textFragment: textFragment, reached: Promise.withResolvers(), released: Promise.withResolvers() };

        this.pendingHolds.push(hold);
        this.everyHold.push(hold);

        return {
            reached: hold.reached.promise,
            release: () =>
            {
                hold.released.resolve();
            },
        };
    }

    /**
     * Reshapes the answer to the next statement whose text contains
     * `textFragment`: `reshape` is given what the fake would have
     * answered and returns what the statement answers instead, such as
     * an INSERT's rows out of order or holding a key it never sent, or an
     * UPDATE that affected two rows. What the fake holds is as it would
     * have been. Spent by that statement.
     */
    public reshapeAnswerToNextStatementContaining(textFragment: string, reshape: (answer: FakeOrmAnswer) => FakeOrmAnswer): this
    {
        this.reshapes.push({ textFragment: textFragment, reshape: reshape });

        return this;
    }

    /**
     * Announces the death of every connection the fake has opened, as
     * the server ending their sessions would: a statement already running
     * on one still answers, and the pool takes each as dead from then on,
     * so a transaction on one is never sent its COMMIT.
     */
    public simulateDeathOfOpenConnections(): void
    {
        for (const connection of this.database.connections)
        {
            connection.simulateDeath();
        }
    }

    /** Every row the INSERTs sent, in the order the fake answered them. */
    public insertedRowsSoFar(): readonly FakeOrmInsertedRow[]
    {
        return [...this.insertedRows];
    }

    /** Every statement run on any connection, grouped by connection in the order they opened. */
    public statements(): readonly FakeOrmStatement[]
    {
        return this.database.statements().map((statement) => ({
            side: statement.side,
            text: statement.text,
            parameters: statement.parameters,
        }));
    }

    /** The statements of `statements()` whose text contains `textFragment`, in the same order. */
    public statementsContaining(textFragment: string): readonly FakeOrmStatement[]
    {
        return this.statements().filter((statement) => statement.text.includes(textFragment));
    }

    /** The text of every statement of `statements()`, in the same order. */
    public statementTexts(): readonly string[]
    {
        return this.statements().map((statement) => statement.text);
    }

    /** Runs `work`, and hands back what it returned beside the statements sent while it ran, in order. */
    public async statementsSentDuring<ResultType>(
        work: () => Promise<ResultType>
    ): Promise<{ readonly result: ResultType; readonly statements: readonly FakeOrmStatement[] }>
    {
        const sentBefore = this.statements().length;
        const result = await work();

        return { result: result, statements: this.statements().slice(sentBefore) };
    }

    /** The one statement of `statements` whose text contains `textFragment`. Fails naming how many did when that is not one. */
    public static onlyStatementContaining(statements: readonly FakeOrmStatement[], textFragment: string): FakeOrmStatement
    {
        const containing = statements.filter((statement) => statement.text.includes(textFragment));
        const [onlyStatement] = containing;

        if (onlyStatement === undefined || containing.length !== 1)
        {
            throw new Error(`Expected one statement containing ${textFragment}, and ${String(containing.length)} did.`);
        }

        return onlyStatement;
    }

    /**
     * The one statement of `statements` whose text begins with
     * `leadingText`, so `'delete from "orders"'` finds that DELETE and
     * not a select that only names the table further on. Fails naming
     * how many did when that is not one.
     */
    public static onlyStatementBeginning(statements: readonly FakeOrmStatement[], leadingText: string): FakeOrmStatement
    {
        const beginning = statements.filter((statement) => statement.text.startsWith(leadingText));
        const [onlyStatement] = beginning;

        if (onlyStatement === undefined || beginning.length !== 1)
        {
            throw new Error(`Expected one statement beginning ${leadingText}, and ${String(beginning.length)} did.`);
        }

        return onlyStatement;
    }

    /**
     * The value `statement` binds to the placeholder that follows the
     * first `conditionText` in its text: given `"orders"."id" =`, the
     * value of `$2` in `where "orders"."id" = $2`. Fails loud when the
     * text holds no such condition, or when its placeholder names no
     * value the statement binds.
     */
    public static boundValueAfter(statement: FakeOrmStatement, conditionText: string): unknown
    {
        const conditionIndex = statement.text.indexOf(`${conditionText} $`);

        if (conditionIndex === -1)
        {
            throw new Error(`The statement holds no condition '${conditionText} $n': ${statement.text}`);
        }

        const placeholderText = statement.text.slice(conditionIndex + conditionText.length + 1);
        const placeholderNumber = Number(/^\$(\d+)/u.exec(placeholderText)?.[1]);

        if (Number.isSafeInteger(placeholderNumber) === false || placeholderNumber < 1 || placeholderNumber > statement.parameters.length)
        {
            throw new Error(`The placeholder after '${conditionText}' names no value the statement binds: ${statement.text}`);
        }

        return statement.parameters[placeholderNumber - 1];
    }

    /** The texts of the INSERT, UPDATE and DELETE statements among `statements`, in order: what they wrote, without the reads. */
    public static writeTextsAmong(statements: readonly FakeOrmStatement[]): readonly string[]
    {
        return statements.map((statement) => statement.text).filter((statementText) => /^(insert|update|delete)\b/u.test(statementText));
    }

    /**
     * The statements run on the connection named `connectionName`,
     * grouped by the physical connections it opened, in the order they
     * opened.
     */
    public statementsOn(connectionName: string): readonly FakeOrmStatement[]
    {
        return this.database.statements({ connectionName: connectionName }).map((statement) => ({
            side: statement.side,
            text: statement.text,
            parameters: statement.parameters,
        }));
    }

    /**
     * Every statement but the reads, in order, by its leading three words
     * with the identifiers unquoted: `begin`, `insert into baskets`,
     * `update baskets set`, for a suite that asserts on the shape of a
     * commit rather than its text.
     */
    public nonReadStatementsByLeadingWords(): readonly string[]
    {
        return this.statements()
            .map((statement) => statement.text)
            .filter((statementText) => statementText.startsWith("select ") === false)
            .map((statementText) => statementText.split(" ").slice(0, 3).join(" ").replaceAll('"', ""));
    }

    /** The INSERT, UPDATE and DELETE statements alone, by their text. */
    public writeStatements(): readonly string[]
    {
        return this.statements()
            .map((statement) => statement.text)
            .filter((statementText) => /^(insert|update|delete)\b/.test(statementText));
    }

    private answer(statement: CompiledStatement): FakeOrmAnswer
    {
        const answer = this.computeAnswer(statement);
        const scriptedReshape = this.reshapes.find((scripted) => statement.text.includes(scripted.textFragment));

        if (scriptedReshape === undefined)
        {
            return answer;
        }

        this.reshapes.splice(this.reshapes.indexOf(scriptedReshape), 1);

        return scriptedReshape.reshape(answer);
    }

    /** What holds `statement` before it is answered: a pending hold it matches, which it spends, or nothing. */
    private holdFor(statement: CompiledStatement): Promise<void> | null
    {
        const hold = this.pendingHolds.find((scripted) => statement.text.includes(scripted.textFragment));

        if (hold === undefined)
        {
            return null;
        }

        this.pendingHolds.splice(this.pendingHolds.indexOf(hold), 1);
        hold.reached.resolve();

        return hold.released.promise;
    }

    private computeAnswer(statement: CompiledStatement): FakeOrmAnswer
    {
        const scriptedAction = this.actions.find((scripted) => statement.text.includes(scripted.textFragment));

        if (scriptedAction !== undefined)
        {
            this.actions.splice(this.actions.indexOf(scriptedAction), 1);
            scriptedAction.action();
        }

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

        const countedSelect = /^select count\(\*\) as "([^"]+)" from (.*)$/.exec(statement.text);

        if (countedSelect !== null)
        {
            const [, alias = "", counted = ""] = countedSelect;

            return FakeOrmDatabase.singleCell(alias, String(this.rowsCountedBy(counted, statement).length));
        }

        const existenceTest = /^select (not )?exists \((select .*)\) as "([^"]+)"$/.exec(statement.text);

        if (existenceTest !== null)
        {
            const [, negation = "", testedSelect = "", alias = ""] = existenceTest;
            const foundRows = this.rowsSelectedBy({ ...statement, text: testedSelect });

            return FakeOrmDatabase.singleCell(alias, negation === "" ? foundRows.length > 0 : foundRows.length === 0);
        }

        const selectedTable = /^select "([^"]+)"\./.exec(statement.text)?.[1];
        const tableRows = selectedTable === undefined ? undefined : this.heldRows.get(selectedTable);

        if (selectedTable !== undefined && tableRows !== undefined)
        {
            return FakeOrmDatabase.answerSelect(selectedTable, tableRows, statement);
        }

        return { rows: [], affectedCount: statement.text.startsWith("update ") ? 1 : 0, columnNames: [] };
    }

    /**
     * The rows a `count(*)` counts: those a select over the same table
     * finds by the count's first condition, when the count reads the
     * table itself, or those the statement it wraps selects, up to that
     * statement's limit.
     */
    private rowsCountedBy(counted: string, statement: CompiledStatement): readonly DatabaseRow[]
    {
        const wrappedSelect = /^\((select .*)\) as "[^"]+"$/.exec(counted)?.[1];

        if (wrappedSelect !== undefined)
        {
            return this.rowsSelectedBy({ ...statement, text: wrappedSelect });
        }

        const countedTable = /^"([^"]+)"/.exec(counted)?.[1] ?? "";

        return FakeOrmDatabase.rowsFoundByFirstCondition(countedTable, this.heldRows.get(countedTable) ?? [], statement);
    }

    /** The rows a select over a held table finds, up to its limit; none from a table the test holds nothing in. */
    private rowsSelectedBy(statement: CompiledStatement): readonly DatabaseRow[]
    {
        const selectedTable = /^select "([^"]+)"\./.exec(statement.text)?.[1] ?? "";

        return FakeOrmDatabase.withinLimit(
            FakeOrmDatabase.rowsFoundByFirstCondition(selectedTable, this.heldRows.get(selectedTable) ?? [], statement),
            statement
        );
    }

    /** A one-row, one-column answer: a count, or an existence test's verdict. */
    private static singleCell(alias: string, cell: DatabaseValue): FakeOrmAnswer
    {
        return { rows: [{ [alias]: cell }], affectedCount: 1, columnNames: [alias] };
    }

    private answerInsert(statement: CompiledStatement): FakeOrmAnswer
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
                const sentValue = FakeOrmDatabase.sentValueOf(rowPlaceholders[offset] ?? "", statement);

                return sentValue === undefined ? [] : [[column, sentValue]];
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
     * The value one entry of an INSERT's row sends: the bound value of a
     * `$n`, the clock's time plus the bound interval of a
     * `now() + $n::interval` (as an expiry is written, the clock standing
     * in for the database's), or nothing for a `default` or any other
     * expression, which the fake does not evaluate.
     */
    private static sentValueOf(entry: string, statement: CompiledStatement): DatabaseValue | undefined
    {
        const placeholderNumber = /^\$(\d+)$/.exec(entry)?.[1];

        if (placeholderNumber !== undefined)
        {
            return statement.parameters[Number(placeholderNumber) - 1] as DatabaseValue;
        }

        const intervalPlaceholderNumber = /^now\(\) \+ \$(\d+)::interval$/.exec(entry)?.[1];

        if (intervalPlaceholderNumber !== undefined)
        {
            return Clock.now().plus(Duration.parse(String(statement.parameters[Number(intervalPlaceholderNumber) - 1])));
        }

        return undefined;
    }

    /**
     * The entries of each row an INSERT's `values` clause lists, in
     * order: `$n`, `default` for a column the row leaves out, or an
     * expression, whose own brackets do not end its row.
     */
    private static valuesTuplesOf(statementText: string): readonly (readonly string[])[]
    {
        const valuesClause = statementText.split(" values ")[1]?.split(/ on conflict | returning /)[0] ?? "";
        const tuples: string[][] = [];
        let depth = 0;
        let entries: string[] = [];
        let entry = "";

        for (const character of valuesClause)
        {
            if (character === "(")
            {
                depth += 1;

                if (depth === 1)
                {
                    entries = [];
                    entry = "";

                    continue;
                }
            }
            else if (character === ")")
            {
                depth -= 1;

                if (depth === 0)
                {
                    entries.push(entry.trim());
                    tuples.push(entries);

                    continue;
                }
            }
            else if (character === "," && depth === 1)
            {
                entries.push(entry.trim());
                entry = "";

                continue;
            }

            if (depth >= 1)
            {
                entry += character;
            }
        }

        return tuples;
    }

    private static answerSelect(tableName: string, tableRows: readonly DatabaseRow[], statement: CompiledStatement): FakeOrmAnswer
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
     * read as a string meets the same key bound as a number, and a cell
     * held with the server's text for it (`DecodedServerText`) by that
     * text, so only the text finds it, as on the server, where array
     * equality compares the bounds too.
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

        return tableRows.filter((row) => soughtValues.includes(String(DecodedServerText.serverTextOf(row[column]) ?? row[column])));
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
        return [...projectionText.matchAll(/"[^"]+"\."([^"]+)"( is not null| is null)? as "([^"]+)"/g)].map((match) => ({
            column: match[1] ?? "",
            alias: match[3] ?? "",
            reading: match[2] === " is not null" ? "is-not-null" : match[2] === " is null" ? "is-null" : "value",
        }));
    }

    private static project(row: DatabaseRow, projectedColumns: readonly ProjectedColumn[]): DatabaseRow
    {
        return Object.fromEntries(projectedColumns.map((projectedColumn) => [projectedColumn.alias, FakeOrmDatabase.read(row, projectedColumn)]));
    }

    /** What one projected entry reads from `row`: the cell, or whether the cell is null. */
    private static read(row: DatabaseRow, projectedColumn: ProjectedColumn): DatabaseValue
    {
        const cell = row[projectedColumn.column] ?? null;

        switch (projectedColumn.reading)
        {
            case "is-null":
                return cell === null;
            case "is-not-null":
                return cell !== null;
            case "value":
                return cell;
        }
    }
}
