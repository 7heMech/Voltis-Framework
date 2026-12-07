import { UserIdReferenceColumn } from "@voltis/modules/Auth/Schema/UserIdReferenceColumn";
import { UserIdType } from "@voltis/modules/Auth/Enums/UserIdType";
import type { AuthTableKey } from "@voltis/modules/Auth/Types/AuthTableKey";
import type { AuthTableNames } from "@voltis/modules/Auth/Types/AuthTableNames";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";

/**
 * The one source of the SQL behind auth's tables, which
 * `auth:install-tables` runs and `--print` shows: the app's users
 * table, and the three tables auth keeps its links and codes in.
 *
 * - **The users table is written from the app's own declaration:** its
 *   name, its column names and the kind of its key are the
 *   declaration's. Only the framework's columns are created: the five
 *   `userColumns()` declares, and the timestamp and soft-delete columns
 *   when the declaration has those options. A column of the app's own
 *   is added to the database by the app.
 * - **Each of the other three refers to the users table,** with a
 *   foreign key that deletes its rows with their user's row.
 * - **Every statement is idempotent, and every identifier is quoted.**
 */
export class AuthSchemaSql
{
    public static readonly displayName: string = "AuthSchemaSql";

    /**
     * Every table the install creates, in the order it creates them:
     * the users table first, since the others refer to it.
     */
    public static readonly TABLE_KEYS: readonly AuthTableKey[] = ["users", "resetTokens", "magicLinks", "verificationCodes"];

    /** The key's type as Postgres reports it, for a declared `id` column's SQL type. */
    private static readonly REPORTED_KEY_TYPES: Readonly<Record<string, string>> = {
        int8: "bigint",
        uuid: "uuid",
    };

    private static readonly LINK_INDEXES: readonly { readonly suffix: string; readonly column: string; readonly isUnique: boolean }[] = [
        // What a link is found by. Unique, so no two links share a token.
        { suffix: "_token_hash_idx", column: "token_hash", isUnique: true },
        // For a user's links: the wait before another is sent, and the earlier ones a new one replaces.
        { suffix: "_user_id_idx", column: UserIdReferenceColumn.COLUMN_NAME, isUnique: false },
        // For the prune of expired links.
        { suffix: "_expires_at_idx", column: "expires_at", isUnique: false },
    ];

    private static readonly CODE_INDEXES: readonly { readonly suffix: string; readonly column: string; readonly isUnique: boolean }[] = [
        // For a user's codes: the newest one, and the wait before another is sent.
        { suffix: "_user_id_idx", column: UserIdReferenceColumn.COLUMN_NAME, isUnique: false },
        // For the prune of expired codes.
        { suffix: "_expires_at_idx", column: "expires_at", isUnique: false },
    ];

    /** The SQL that creates every one of auth's tables. */
    public static render(usersTable: TableDefinition, tableNames: AuthTableNames): string
    {
        return AuthSchemaSql.renderTables(usersTable, tableNames, AuthSchemaSql.TABLE_KEYS);
    }

    /** The SQL that creates the tables named, in the order `TABLE_KEYS` gives. */
    public static renderTables(usersTable: TableDefinition, tableNames: AuthTableNames, tableKeys: readonly AuthTableKey[]): string
    {
        const tableStatements = AuthSchemaSql.TABLE_KEYS
            .filter((tableKey) => tableKeys.includes(tableKey))
            .map((tableKey) => AuthSchemaSql.renderTable(tableKey, usersTable, tableNames));

        return [
            // The type of every email column. It compares text without
            // regard to letter case, so an address is unique whatever
            // case it is typed in.
            "create extension if not exists citext with schema public;",
            ...tableStatements,
        ].join("\n\n");
    }

    /** The name a table has in the database. */
    public static tableNameOf(tableKey: AuthTableKey, usersTable: TableDefinition, tableNames: AuthTableNames): string
    {
        return tableKey === "users" ? usersTable.name : tableNames[tableKey];
    }

    /** The names of the columns the install gives a table, as the database holds them. */
    public static installedColumnNames(tableKey: AuthTableKey, usersTable: TableDefinition): readonly string[]
    {
        return AuthSchemaSql.columnsOf(tableKey, usersTable).map(([columnName]) => columnName);
    }

    /** The name of every column the users table's declaration has, as the database holds it. */
    public static declaredColumnNames(usersTable: TableDefinition): readonly string[]
    {
        return usersTable.columns.map((column) => column.columnName);
    }

    public static keyColumnName(usersTable: TableDefinition): string
    {
        return usersTable.column("id").columnName;
    }

    /** The type Postgres reports for the key column the declaration gives the users table. */
    public static reportedKeyTypeOf(usersTable: TableDefinition): string
    {
        return AuthSchemaSql.REPORTED_KEY_TYPES[usersTable.column("id").definition.sqlType] ?? "bigint";
    }

    public static quoteIdentifier(identifier: string): string
    {
        return `"${identifier.replaceAll('"', '""')}"`;
    }

    private static renderTable(tableKey: AuthTableKey, usersTable: TableDefinition, tableNames: AuthTableNames): string
    {
        const tableName = AuthSchemaSql.tableNameOf(tableKey, usersTable, tableNames);
        const quotedTable = AuthSchemaSql.quoteIdentifier(tableName);
        const columnLines = AuthSchemaSql.columnsOf(tableKey, usersTable)
            .map(([columnName, columnType]) => `    ${AuthSchemaSql.quoteIdentifier(columnName)} ${columnType}`);

        if (tableKey === "users")
        {
            const emailColumn = AuthSchemaSql.quoteIdentifier(usersTable.column("email").columnName);
            const uniqueEmail = `    constraint ${AuthSchemaSql.quoteIdentifier(AuthSchemaSql.emailConstraintNameOf(usersTable))} unique (${emailColumn})`;

            return `create table if not exists ${quotedTable} (\n${[...columnLines, uniqueEmail].join(",\n")}\n);`;
        }

        const indexLines = (tableKey === "verificationCodes" ? AuthSchemaSql.CODE_INDEXES : AuthSchemaSql.LINK_INDEXES).map((index) =>
        {
            const quotedIndex = AuthSchemaSql.quoteIdentifier(`${tableName}${index.suffix}`);

            return `create ${index.isUnique ? "unique " : ""}index if not exists ${quotedIndex} on ${quotedTable} ` +
                `(${AuthSchemaSql.quoteIdentifier(index.column)});`;
        });

        return [`create table if not exists ${quotedTable} (\n${columnLines.join(",\n")}\n);`, ...indexLines].join("\n");
    }

    private static emailConstraintNameOf(usersTable: TableDefinition): string
    {
        const emailConstraint = usersTable.uniqueConstraints.find(
            (uniqueConstraint) => uniqueConstraint.columns.length === 1 && uniqueConstraint.columns[0]?.propertyName === "email"
        );

        return emailConstraint === undefined ? `${usersTable.name}_email_key` : emailConstraint.name;
    }

    private static columnsOf(tableKey: AuthTableKey, usersTable: TableDefinition): readonly (readonly [string, string])[]
    {
        switch (tableKey)
        {
            case "users":
                return AuthSchemaSql.usersColumnsOf(usersTable);
            case "resetTokens":
            case "magicLinks":
                return [
                    ["id", "uuid primary key"],
                    [UserIdReferenceColumn.COLUMN_NAME, AuthSchemaSql.userReferenceTypeOf(usersTable)],
                    ["email", "citext not null"],
                    ["token_hash", "text not null"],
                    ["expires_at", "timestamptz(3) not null"],
                    ["created_at", "timestamptz(3) not null default now()"],
                ];
            case "verificationCodes":
                return [
                    ["id", "uuid primary key"],
                    [UserIdReferenceColumn.COLUMN_NAME, AuthSchemaSql.userReferenceTypeOf(usersTable)],
                    ["purpose", "text not null"],
                    ["email", "citext"],
                    ["code_hash", "text"],
                    ["failed_attempts", "integer not null default 0"],
                    ["expires_at", "timestamptz(3)"],
                    ["send_failed_at", "timestamptz(3)"],
                    ["created_at", "timestamptz(3) not null default now()"],
                ];
        }
    }

    /**
     * The type of a `user_id` column: the kind of the users table's
     * key, referring to it, so the row goes when its user's row is
     * deleted.
     */
    private static userReferenceTypeOf(usersTable: TableDefinition): string
    {
        const keyColumn = usersTable.column("id");
        const userIdType = keyColumn.definition.sqlType === "uuid" ? UserIdType.Uuid : UserIdType.Bigint;

        return `${UserIdReferenceColumn.sqlTypeFor(userIdType)} not null references ${AuthSchemaSql.quoteIdentifier(usersTable.name)} ` +
            `(${AuthSchemaSql.quoteIdentifier(keyColumn.columnName)}) on delete cascade`;
    }

    private static usersColumnsOf(usersTable: TableDefinition): readonly (readonly [string, string])[]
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
            [usersTable.column("sessionsInvalidatedStamp").columnName, "text not null default gen_random_uuid()::text"],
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
