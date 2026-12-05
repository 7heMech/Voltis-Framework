import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { AuthSchemaSql } from "@voltis/modules/Auth/Install/AuthSchemaSql";
import type { AuthTableKey } from "@voltis/modules/Auth/Types/AuthTableKey";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionSettings } from "@voltis/modules/Session/SessionSettings";
import { authConfig } from "@voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
import type { TestUsersTableForm } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { FakeCatalogueRelation } from "@voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";

/** What a case may change about the auth tables `AuthTableCatalogue.authTables()` describes. */
export type AuthTableCatalogueOptions = {
    /** The tables left out, as a database the install has not fully run on has them. None when omitted. */
    readonly leftOut?: readonly AuthTableKey[];

    /**
     * Whether the users table has the app's own columns besides the
     * framework's, as an app adds them after the install. Only the
     * framework's columns, as `auth:install-tables` creates them, when
     * omitted.
     */
    readonly withOwnColumns?: boolean;
};

/**
 * The tables a database that signing in needs would report, as rows of a
 * `FakeSearchPathCatalogue`, for the suites that read what is installed:
 * the users table's inspector, the installation status and the install
 * command. Each table is built from the same column lists the install
 * creates it from (`AuthSchemaSql`, `SessionSchemaSql`), so the catalogue
 * cannot drift from what the install makes. The key columns carry the
 * type Postgres reports for the users table's key; every other column is
 * reported as `text`, since the inspectors read names and the key's type
 * only. Every table is in `public`, under the fixture config's names.
 */
export class AuthTableCatalogue
{
    public static readonly displayName: string = "AuthTableCatalogue";

    /** The session table as `session:install-table` creates it, its user id column of `userIdColumnType`. */
    public static sessionTable(userIdColumnType: string = "bigint"): FakeCatalogueRelation
    {
        return {
            schemaName: "public",
            tableName: SessionSettings.DEFAULT_TABLE_NAME,
            columns: SessionSchemaSql.columnNames().map((columnName) => ({
                name: columnName,
                type: columnName === SessionSchemaSql.USER_ID_COLUMN ? userIdColumnType : "text",
            })),
        };
    }

    /** Auth's tables as `auth:install-tables` creates them for the users table `form`, shaped by `options`. */
    public static authTables(form: TestUsersTableForm, options: AuthTableCatalogueOptions = {}): FakeCatalogueRelation[]
    {
        const declaration = form.$definition;
        const keyType = AuthSchemaSql.reportedKeyTypeOf(declaration);
        const tableNames = AuthSettings.fromConfig(authConfig).tableNames;
        const leftOut = options.leftOut ?? [];

        return AuthSchemaSql.TABLE_KEYS.filter((tableKey) => leftOut.includes(tableKey) === false).map((tableKey) =>
        {
            const columnNames = tableKey === "users" && options.withOwnColumns === true
                ? AuthSchemaSql.declaredColumnNames(declaration)
                : AuthSchemaSql.installedColumnNames(tableKey, declaration);

            return {
                schemaName: "public",
                tableName: AuthSchemaSql.tableNameOf(tableKey, declaration, tableNames),
                columns: columnNames.map((columnName) => ({
                    name: columnName,
                    type: AuthTableCatalogue.isKeyColumn(tableKey, columnName) ? keyType : "text",
                })),
            };
        });
    }

    /** Whether `columnName` of the table `tableKey` holds a user's key: the users table's `id`, and every other table's `user_id`. */
    private static isKeyColumn(tableKey: AuthTableKey, columnName: string): boolean
    {
        return tableKey === "users" ? columnName === "id" : columnName === "user_id";
    }
}
