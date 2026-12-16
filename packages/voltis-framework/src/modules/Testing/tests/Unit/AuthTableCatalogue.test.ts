import { describe, expect, test } from "bun:test";
import { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { AuthSchemaSql } from "#voltis/modules/Auth/Install/AuthSchemaSql";
import { SessionSchemaSql } from "#voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionSettings } from "#voltis/modules/Session/SessionSettings";
import { authConfig } from "#voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
import { AuthTableCatalogue } from "#voltis/modules/Testing/Internal/Auth/AuthTableCatalogue";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { FakeCatalogueRelation } from "#voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";

/**
 * The catalogue of installed tables the inspector, installation status
 * and install command suites read. A table it got wrong would make those
 * suites pass against a database the install never makes, so these cases
 * pin that each table is named and shaped as the install creates it, that
 * a key column carries the users table's key type, and that the options
 * leave a table out or add the app's own columns as asked.
 */

const TABLE_NAMES = AuthSettings.fromConfig(authConfig).tableNames;

/** The relation of `relations` named `tableName`. Fails loud when there is none. */
function relationNamed(relations: readonly FakeCatalogueRelation[], tableName: string): FakeCatalogueRelation
{
    const relation = relations.find((candidate) => candidate.tableName === tableName);

    if (relation === undefined)
    {
        throw new Error(`The catalogue holds no table named ${tableName}.`);
    }

    return relation;
}

/** The type the catalogue gives `columnName` of `relation`, or `undefined` when it has no such column. */
function typeOf(relation: FakeCatalogueRelation, columnName: string): string | undefined
{
    return relation.columns.find((column) => column.name === columnName)?.type;
}

describe("AuthTableCatalogue.authTables()", () =>
{
    test("holds the four tables in public under the fixture config's names, each with the columns the install creates", () =>
    {
        const relations = AuthTableCatalogue.authTables(TestUsersTable.bigint);
        const declaration = TestUsersTable.bigint.$definition;

        expect(relations.map((relation) => [relation.schemaName, relation.tableName])).toEqual([
            ["public", "users"],
            ["public", TABLE_NAMES.resetTokens],
            ["public", TABLE_NAMES.magicLinks],
            ["public", TABLE_NAMES.verificationCodes],
        ]);

        for (const tableKey of AuthSchemaSql.TABLE_KEYS)
        {
            const tableName = AuthSchemaSql.tableNameOf(tableKey, declaration, TABLE_NAMES);

            expect(relationNamed(relations, tableName).columns.map((column) => column.name)).toEqual([...AuthSchemaSql.installedColumnNames(tableKey, declaration)]);
        }
    });

    test.each([
        ["bigint", TestUsersTable.bigint, "bigint"],
        ["uuid", TestUsersTable.uuid, "uuid"],
    ])("with the %s users table, the users table's id and every other table's user_id carry that key type, and other columns are text", (_form, form, keyType) =>
    {
        const relations = AuthTableCatalogue.authTables(form);

        expect(typeOf(relationNamed(relations, "users"), "id")).toBe(keyType);
        expect(typeOf(relationNamed(relations, "users"), "email")).toBe("text");
        expect(typeOf(relationNamed(relations, TABLE_NAMES.magicLinks), "user_id")).toBe(keyType);
        expect(typeOf(relationNamed(relations, TABLE_NAMES.verificationCodes), "user_id")).toBe(keyType);
        expect(typeOf(relationNamed(relations, TABLE_NAMES.magicLinks), "id")).toBe("text");
    });

    test("leftOut leaves out only the tables it names", () =>
    {
        const relations = AuthTableCatalogue.authTables(TestUsersTable.bigint, { leftOut: ["magicLinks", "users"] });

        expect(relations.map((relation) => relation.tableName)).toEqual([TABLE_NAMES.resetTokens, TABLE_NAMES.verificationCodes]);
    });

    test("withOwnColumns gives the users table the app's own columns beside the framework's, as an app adds them after the install", () =>
    {
        const installed = relationNamed(AuthTableCatalogue.authTables(TestUsersTable.bigint), "users");
        const completed = relationNamed(AuthTableCatalogue.authTables(TestUsersTable.bigint, { withOwnColumns: true }), "users");

        expect(installed.columns.map((column) => column.name)).not.toContain("first_name");
        expect(completed.columns.map((column) => column.name)).toEqual([...AuthSchemaSql.declaredColumnNames(TestUsersTable.bigint.$definition)]);
        expect(completed.columns.map((column) => column.name)).toContain("first_name");
    });
});

describe("AuthTableCatalogue.sessionTable()", () =>
{
    test("is the session table in public under its default name, with the install's columns, its user id of the type asked for", () =>
    {
        const bigintKeyed = AuthTableCatalogue.sessionTable();
        const uuidKeyed = AuthTableCatalogue.sessionTable("uuid");

        expect([bigintKeyed.schemaName, bigintKeyed.tableName]).toEqual(["public", SessionSettings.DEFAULT_TABLE_NAME]);
        expect(bigintKeyed.columns.map((column) => column.name)).toEqual([...SessionSchemaSql.columnNames()]);
        expect(typeOf(bigintKeyed, SessionSchemaSql.USER_ID_COLUMN)).toBe("bigint");
        expect(typeOf(uuidKeyed, SessionSchemaSql.USER_ID_COLUMN)).toBe("uuid");
    });
});
