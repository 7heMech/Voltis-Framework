import { describe, expect, test } from "bun:test";

import { MailHistorySchemaSql } from "@voltis/modules/Mail/History/MailHistorySchemaSql";
import { MailHistoryTable } from "@voltis/modules/Mail/History/MailHistoryTable";

/**
 * The SQL `mail:install-table` runs, and the table the history writes
 * through. The two are written by hand in two files: the SQL creates the
 * columns, and the declaration is what every insert and prune is built
 * from. A column added to one and not the other would fail the first
 * write to a freshly installed table, so this file holds them in step.
 */

/** What Postgres keeps of a name, in bytes. A longer one is cut, so two long names can end up the same. */
const POSTGRES_NAME_BYTES: number = 63;

/** The SQL type the install SQL writes for each type the declaration names. */
const SQL_TYPE_WRITTEN_FOR: Readonly<Record<string, (precision: number | null) => string>> = {
    uuid: () => "uuid",
    text: () => "text",
    jsonb: () => "jsonb",
    int4: () => "integer",
    timestamptz: (precision) => `timestamptz(${precision})`,
};

type ColumnFacts = {
    readonly name: string;
    readonly sqlType: string;
    readonly isNullable: boolean;
    readonly isPrimaryKey: boolean;
};

/** Each column of the `create table` statement in `sql`, read from its own line. */
function columnsCreatedBy(sql: string): readonly ColumnFacts[]
{
    const columnLines = sql.split("\n").filter((line) => line.startsWith("    \""));

    return columnLines.map((columnLine) =>
    {
        const written = /^ {4}"([^"]+)" ([^\s,]+)( primary key| not null)?,?$/u.exec(columnLine);

        if (written?.[1] === undefined || written[2] === undefined)
        {
            throw new Error(`A column line of the install SQL is not in the form this test reads: ${columnLine}`);
        }

        const constraint = written[3] ?? "";

        return {
            name: written[1],
            sqlType: written[2],
            isNullable: constraint === "",
            isPrimaryKey: constraint === " primary key",
        };
    });
}

/** Each column `MailHistoryTable.declare()` declares, in the words the install SQL uses. */
function columnsDeclared(): readonly ColumnFacts[]
{
    return MailHistoryTable.declare("mail_history").$definition.columns.map((column) =>
    {
        const writtenType = SQL_TYPE_WRITTEN_FOR[column.definition.sqlType];

        if (writtenType === undefined)
        {
            throw new Error(`The history table declares a '${column.definition.sqlType}' column, which this test has no SQL type for.`);
        }

        const precision: unknown = Reflect.get(column.definition, "precision");

        return {
            name: column.columnName,
            sqlType: writtenType(typeof precision === "number" ? precision : null),
            isNullable: column.definition.isNullable,
            isPrimaryKey: column.definition.isPrimary,
        };
    });
}

/** The name of each index `sql` creates, unquoted. */
function indexNamesCreatedBy(sql: string): readonly string[]
{
    return [...sql.matchAll(/^create index if not exists "([^"]+)" on /gmu)].map((match) => match[1] as string);
}

describe("MailHistorySchemaSql — the SQL mail:install-table runs", () =>
{
    test("for the default table name, it is exactly this", () =>
    {
        expect(MailHistorySchemaSql.render("mail_history")).toBe([
            "create table if not exists \"mail_history\" (",
            "    \"id\" uuid primary key,",
            "    \"message_id\" text not null,",
            "    \"mailer\" text not null,",
            "    \"status\" text not null,",
            "    \"mail_class\" text,",
            "    \"subject\" text,",
            "    \"sender\" text,",
            "    \"recipients\" jsonb not null,",
            "    \"attempts\" integer not null,",
            "    \"error\" text,",
            "    \"recorded_at\" timestamptz(3) not null",
            ");",
            "create index if not exists \"mail_history_message_id_idx\" on \"mail_history\" (\"message_id\");",
            "create index if not exists \"mail_history_recorded_at_idx\" on \"mail_history\" (\"recorded_at\");",
        ].join("\n"));
    });

    test("every statement can be run again on a database that already has the table: each says 'if not exists'", () =>
    {
        const statements = MailHistorySchemaSql.render("mail_history").split(";\n");

        expect(statements).toHaveLength(3);
        expect(statements.every((statement) => /^create (table|index) if not exists /u.test(statement))).toBe(true);
    });

    test("the table's name is used for the table and for each index, so two history tables in one database never share an index", () =>
    {
        const sql = MailHistorySchemaSql.render("sent_mail");

        expect(sql).toContain("create table if not exists \"sent_mail\" (");
        expect(indexNamesCreatedBy(sql)).toEqual(["sent_mail_message_id_idx", "sent_mail_recorded_at_idx"]);
        expect(sql).not.toContain("mail_history");
    });

    test("columnNames() lists the columns the SQL creates, in order, which is what a table is checked against", () =>
    {
        expect(MailHistorySchemaSql.columnNames()).toEqual(columnsCreatedBy(MailHistorySchemaSql.render("mail_history")).map((column) => column.name));
        expect(MailHistorySchemaSql.columnNames()).toEqual([
            "id", "message_id", "mailer", "status", "mail_class", "subject", "sender", "recipients", "attempts", "error", "recorded_at",
        ]);
    });

    test("quoteIdentifier() doubles a quote inside a name, so a name can never close its own quotes", () =>
    {
        expect(MailHistorySchemaSql.quoteIdentifier("mail_history")).toBe("\"mail_history\"");
        expect(MailHistorySchemaSql.quoteIdentifier("odd\"name")).toBe("\"odd\"\"name\"");
        expect(MailHistorySchemaSql.quoteIdentifier("\"; drop table users; --")).toBe("\"\"\"; drop table users; --\"");
    });
});

describe("MailHistorySchemaSql — in step with the table the history writes through", () =>
{
    test("the SQL creates exactly the columns MailHistoryTable declares: the same names, types, nullability and primary key, in the same order", () =>
    {
        const created = columnsCreatedBy(MailHistorySchemaSql.render("mail_history"));

        // Guards the guard: a reader that found no column would agree with anything.
        expect(created.length).toBeGreaterThan(5);
        expect(created).toEqual(columnsDeclared());
    });

    test("exactly one column is the primary key, and it is id", () =>
    {
        expect(columnsDeclared().filter((column) => column.isPrimaryKey).map((column) => column.name)).toEqual(["id"]);
    });

    test("the columns a mail may have nothing to put in are the nullable ones: its class, subject, sender and error", () =>
    {
        expect(columnsDeclared().filter((column) => column.isNullable).map((column) => column.name))
            .toEqual(["mail_class", "subject", "sender", "error"]);
    });

    test("every index is on a column the table has", () =>
    {
        const sql = MailHistorySchemaSql.render("mail_history");
        const indexedColumns = [...sql.matchAll(/^create index if not exists "[^"]+" on "[^"]+" \("([^"]+)"\);?$/gmu)].map((match) => match[1]);

        expect(indexedColumns).toEqual(["message_id", "recorded_at"]);
        expect(indexedColumns.every((columnName) => MailHistorySchemaSql.columnNames().includes(columnName as string))).toBe(true);
    });
});

describe("MailHistorySchemaSql — how long a table's name may be", () =>
{
    const longestTableNameBytes = POSTGRES_NAME_BYTES - MailHistorySchemaSql.LONGEST_INDEX_SUFFIX_BYTES;

    test("LONGEST_INDEX_SUFFIX_BYTES is the length of the longest suffix an index adds to the table's name", () =>
    {
        const suffixes = indexNamesCreatedBy(MailHistorySchemaSql.render("t")).map((indexName) => indexName.slice("t".length));

        expect(suffixes).toEqual(["_message_id_idx", "_recorded_at_idx"]);
        expect(MailHistorySchemaSql.LONGEST_INDEX_SUFFIX_BYTES).toBe(Math.max(...suffixes.map((suffix) => Buffer.byteLength(suffix, "utf8"))));
    });

    test("with the longest name the config allows, the longest index name is exactly the 63 bytes Postgres keeps", () =>
    {
        const indexNames = indexNamesCreatedBy(MailHistorySchemaSql.render("m".repeat(longestTableNameBytes)));
        const indexNameBytes = indexNames.map((indexName) => Buffer.byteLength(indexName, "utf8"));

        expect(Math.max(...indexNameBytes)).toBe(POSTGRES_NAME_BYTES);
    });

    test("one byte more would give an index name Postgres cuts, which is why the config refuses it", () =>
    {
        const indexNames = indexNamesCreatedBy(MailHistorySchemaSql.render("m".repeat(longestTableNameBytes + 1)));
        const indexNameBytes = indexNames.map((indexName) => Buffer.byteLength(indexName, "utf8"));

        expect(Math.max(...indexNameBytes)).toBe(POSTGRES_NAME_BYTES + 1);
    });
});
