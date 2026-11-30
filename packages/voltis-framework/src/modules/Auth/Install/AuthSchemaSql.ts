import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * The one source of the SQL behind the users table, which
 * `auth:install-tables` runs and `--print` shows. It is written from
 * the app's own declaration: the table's name, its column names and the
 * kind of its key are the declaration's.
 *
 * It creates the framework's columns only: the five `userColumns()`
 * declares, and the timestamp and soft-delete columns when the
 * declaration has those options. A column of the app's own is added to
 * the database by the app. Every statement is idempotent, and every
 * identifier is quoted.
 */
export class AuthSchemaSql
{
    public static readonly displayName: string = "AuthSchemaSql";

    /** The key's type as Postgres reports it, for a declared `id` column's SQL type. */
    private static readonly REPORTED_KEY_TYPES: Readonly<Record<string, string>> = {
        int8: "bigint",
        uuid: "uuid",
    };

    public static render(usersTable: TableDefinition): string
    {
        const quotedTable = AuthSchemaSql.quoteIdentifier(usersTable.name);
        const columnLines = AuthSchemaSql.columnsOf(usersTable)
            .map(([columnName, columnType]) => `    ${AuthSchemaSql.quoteIdentifier(columnName)} ${columnType}`);
        const emailColumn = AuthSchemaSql.quoteIdentifier(usersTable.column("email").columnName);
        const uniqueEmail = `    constraint ${AuthSchemaSql.quoteIdentifier(AuthSchemaSql.emailConstraintNameOf(usersTable))} unique (${emailColumn})`;

        return [
            // The email column's type. It compares text without regard to
            // letter case, so an address is unique whatever case it is
            // typed in.
            "create extension if not exists citext with schema public;",
            `create table if not exists ${quotedTable} (\n${[...columnLines, uniqueEmail].join(",\n")}\n);`,
        ].join("\n");
    }

    /** The names of the columns the install creates, as the database holds them. */
    public static installedColumnNames(usersTable: TableDefinition): readonly string[]
    {
        return AuthSchemaSql.columnsOf(usersTable).map(([columnName]) => columnName);
    }

    /** The name of every column the declaration has, as the database holds it. */
    public static declaredColumnNames(usersTable: TableDefinition): readonly string[]
    {
        return usersTable.columns.map((column) => column.columnName);
    }

    public static keyColumnName(usersTable: TableDefinition): string
    {
        return usersTable.column("id").columnName;
    }

    /** The type Postgres reports for the key column the declaration gives the table. */
    public static reportedKeyTypeOf(usersTable: TableDefinition): string
    {
        return AuthSchemaSql.REPORTED_KEY_TYPES[usersTable.column("id").definition.sqlType] ?? "bigint";
    }

    public static quoteIdentifier(identifier: string): string
    {
        return `"${identifier.replaceAll('"', '""')}"`;
    }

    private static emailConstraintNameOf(usersTable: TableDefinition): string
    {
        const emailConstraint = usersTable.uniqueConstraints.find(
            (uniqueConstraint) => uniqueConstraint.columns.length === 1 && uniqueConstraint.columns[0]?.propertyName === "email"
        );

        return emailConstraint === undefined ? `${usersTable.name}_email_key` : emailConstraint.name;
    }

    private static columnsOf(usersTable: TableDefinition): readonly (readonly [string, string])[]
    {
        const keyColumn = usersTable.column("id");
        const keyType = keyColumn.definition.sqlType === "uuid"
            ? "uuid primary key default uuidv7()"
            : `bigint generated ${keyColumn.definition.identityGeneration ?? "always"} as identity primary key`;
        const columns: (readonly [string, string])[] = [
            [keyColumn.columnName, keyType],
            [usersTable.column("email").columnName, "citext not null"],
            [usersTable.column("passwordHash").columnName, "text"],
            [usersTable.column("emailVerifiedAt").columnName, "timestamptz(3)"],
            [usersTable.column("sessionsInvalidatedCount").columnName, "integer not null default 0"],
        ];

        if (usersTable.timestampColumns !== null)
        {
            columns.push([usersTable.column(usersTable.timestampColumns.createdAt).columnName, "timestamptz(3) not null default now()"]);
            columns.push([usersTable.column(usersTable.timestampColumns.updatedAt).columnName, "timestamptz(3) not null default now()"]);
        }

        if (usersTable.softDeleteColumn !== null)
        {
            columns.push([usersTable.column(usersTable.softDeleteColumn).columnName, "timestamptz(3)"]);
        }

        return columns;
    }
}
