import { describe, expect, test } from "bun:test";

import { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { VerificationCodesTable } from "#voltis/modules/Auth/Codes/VerificationCodesTable";
import type { AuthConfigShape } from "#voltis/modules/Auth/Config/AuthConfig";
import { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { AuthConfigInvalidError } from "#voltis/modules/Auth/Errors/AuthConfigInvalidError";
import { AuthTableMismatchError } from "#voltis/modules/Auth/Errors/AuthTableMismatchError";
import { AuthSchemaSql } from "#voltis/modules/Auth/Install/AuthSchemaSql";
import { AuthConfigValidator } from "#voltis/modules/Auth/Internal/AuthConfigValidator";
import { AuthLinksTable } from "#voltis/modules/Auth/Links/AuthLinksTable";
import type { AuthTableNames } from "#voltis/modules/Auth/Types/AuthTableNames";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { TestTableInspections } from "#voltis/modules/Testing/Internal/Database/TestTableInspections";

/**
 * Drift guard between two things written apart: the SQL the install
 * creates auth's tables with, and the table declarations the module's
 * statements are built from at runtime. A column the statements write
 * that the install never creates fails only once an app is running, and
 * a column created nullable that the statements read as never null hands
 * the app a value it did not expect. This also holds each of the three
 * table refusals to the setting it tells the developer to change, so a
 * refusal never names a setting that does not name that table.
 */

const TABLE_NAMES: AuthTableNames = {
    resetTokens: "reset_tokens",
    magicLinks: "magic_login_links",
    verificationCodes: "email_verification_codes",
};

/** One of auth's three tables of links and codes, with its runtime declaration for a kind of key. */
const LINK_AND_CODE_TABLES = [
    ["resetTokens", (userIdType: UserIdType) => AuthLinksTable.declare(TABLE_NAMES.resetTokens, userIdType).$definition],
    ["magicLinks", (userIdType: UserIdType) => AuthLinksTable.declare(TABLE_NAMES.magicLinks, userIdType).$definition],
    ["verificationCodes", (userIdType: UserIdType) => VerificationCodesTable.declare(TABLE_NAMES.verificationCodes, userIdType).$definition],
] as const;

/** Each table whose name is a setting, with the setting's key path. */
const TABLE_SETTINGS = [
    ["resetTokens", "passwords.table"],
    ["magicLinks", "magicLinks.table"],
    ["verificationCodes", "verification.table"],
] as const;

const PAGES: AuthConfigShape["pages"] = {
    signIn: "/sign-in",
    home: "/",
    verifyEmail: "/verify-email",
    resetPassword: "/reset-password",
    setPassword: "/set-password",
    magicLink: "/sign-in/link",
};

/** The users table's declaration for a kind of key. */
function usersDefinitionFor(userIdType: UserIdType): TableDefinition
{
    return TestUsersTable.withKey(userIdType).$definition as unknown as TableDefinition;
}

/** Each column line of a `create table` statement, by the column's name: its type and its clauses. */
function columnClausesOf(sql: string, tableName: string): ReadonlyMap<string, string>
{
    const statement = new RegExp(`create table if not exists "${tableName}" \\(\\n([\\s\\S]*?)\\n\\);`, "u").exec(sql);

    if (statement?.[1] === undefined)
    {
        throw new Error(`The install SQL creates no table '${tableName}'.`);
    }

    return new Map(statement[1].split(",\n")
        .map((line) => /^ {4}"([^"]+)" (.+)$/u.exec(line))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => [match[1] as string, match[2] as string]));
}

/** Whether an install column's clauses make it refuse null: `not null`, or a primary key. */
function refusesNull(clauses: string): boolean
{
    return clauses.includes("not null") || clauses.includes("primary key");
}

describe("the install SQL agrees with the runtime declarations of the tables of links and codes", () =>
{
    test.each(LINK_AND_CODE_TABLES.flatMap(([tableKey, declare]) => [
        [tableKey, UserIdType.Bigint, declare],
        [tableKey, UserIdType.Uuid, declare],
    ] as const))("%s, under a %s key: the install creates exactly the columns the statements read and write", (tableKey, userIdType, declare) =>
    {
        const declared = declare(userIdType) as unknown as TableDefinition;
        const installed = AuthSchemaSql.installedColumnNames(tableKey, usersDefinitionFor(userIdType));

        expect(declared.columns.map((column) => column.columnName).toSorted()).toEqual([...installed].toSorted());
    });

    test.each(LINK_AND_CODE_TABLES.map(([tableKey, declare]) => [tableKey, declare] as const))("%s: a column the statements read as never null is created not null, and one they read as nullable is created nullable", (tableKey, declare) =>
    {
        const declared = declare(UserIdType.Bigint) as unknown as TableDefinition;
        const clausesByColumn = columnClausesOf(
            AuthSchemaSql.render(usersDefinitionFor(UserIdType.Bigint), TABLE_NAMES),
            TABLE_NAMES[tableKey]
        );

        for (const column of declared.columns)
        {
            const clauses = clausesByColumn.get(column.columnName) ?? "";

            expect([column.columnName, refusesNull(clauses)]).toEqual([column.columnName, column.definition.isNullable === false]);
        }
    });

    test.each(LINK_AND_CODE_TABLES.flatMap(([tableKey, declare]) => [
        [tableKey, UserIdType.Bigint, "int8", "bigint", declare],
        [tableKey, UserIdType.Uuid, "uuid", "uuid", declare],
    ] as const))("%s, under a %s key: user_id is declared and created as the users table's key is", (tableKey, userIdType, declaredType, installedType, declare) =>
    {
        const declared = declare(userIdType) as unknown as TableDefinition;
        const clausesByColumn = columnClausesOf(AuthSchemaSql.render(usersDefinitionFor(userIdType), TABLE_NAMES), TABLE_NAMES[tableKey]);

        expect(declared.column("userId").definition.sqlType).toBe(declaredType);
        expect(clausesByColumn.get("user_id")).toStartWith(`${installedType} not null references`);
        expect(AuthSchemaSql.reportedKeyTypeOf(usersDefinitionFor(userIdType))).toBe(installedType);
    });
});

describe("the install SQL agrees with the users table's declaration", () =>
{
    test.each([
        ["bigint", TestUsersTable.bigint],
        ["uuid", TestUsersTable.uuid],
        ["soft-delete", TestUsersTable.withSoftDeletes],
    ] as const)("the %s table: every column the install creates is one its declaration has, under the same name", (_label, usersTable) =>
    {
        const definition = usersTable.$definition as unknown as TableDefinition;

        expect(AuthSchemaSql.installedColumnNames("users", definition).filter((columnName) => AuthSchemaSql.declaredColumnNames(definition).includes(columnName) === false)).toEqual([]);
    });

    test("the framework's five columns are created with the nullability the statements and the guard expect", () =>
    {
        const definition = TestUsersTable.bigint.$definition as unknown as TableDefinition;
        const clausesByColumn = columnClausesOf(AuthSchemaSql.render(definition, TABLE_NAMES), "users");

        for (const propertyName of ["id", "email", "passwordHash", "emailVerifiedAt", "sessionsInvalidatedStamp"])
        {
            const column = definition.column(propertyName);

            expect([propertyName, refusesNull(clausesByColumn.get(column.columnName) ?? "")]).toEqual([propertyName, column.definition.isNullable === false]);
        }
    });
});

describe("each table refusal names the setting that names that table", () =>
{
    test.each(TABLE_SETTINGS)("a refused %s table tells the developer to change auth.%s, which is the setting that table's name is read from", (tableKey, settingPath) =>
    {
        const [blockName, settingName] = settingPath.split(".") as [string, string];
        const settings = AuthSettings.fromConfig({ pages: PAGES, [blockName]: { [settingName]: "renamed_table" } } as AuthConfigShape);
        const refusal = new AuthTableMismatchError(tableKey, TestTableInspections.mismatched(TABLE_NAMES[tableKey], ["token_hash"]), null);

        expect(settings.tableNames[tableKey]).toBe("renamed_table");
        expect(refusal.message).toContain(`with the setting auth.${settingPath}`);
    });

    test.each(TABLE_SETTINGS)("the %s table's setting is the key the config check refuses a bad name under, so both name it the same way", (_tableKey, settingPath) =>
    {
        const [blockName, settingName] = settingPath.split(".") as [string, string];
        const refusal = FailureCapture.thrown(
            () => AuthConfigValidator.validate({ pages: PAGES, [blockName]: { [settingName]: "not a name" } } as AuthConfigShape),
            AuthConfigInvalidError
        );

        expect(refusal.configKeyPath).toBe(`auth.${settingPath}`);
    });

    test("no refusal of one table names another table's setting", () =>
    {
        for (const [tableKey, settingPath] of TABLE_SETTINGS)
        {
            const message = new AuthTableMismatchError(tableKey, TestTableInspections.notATable(TABLE_NAMES[tableKey], "view"), null).message;
            const otherSettings = TABLE_SETTINGS.filter(([otherKey]) => otherKey !== tableKey).map(([, otherPath]) => `auth.${otherPath}`);

            expect([tableKey, message.includes(`auth.${settingPath}`)]).toEqual([tableKey, true]);
            expect([tableKey, otherSettings.filter((otherSetting) => message.includes(otherSetting))]).toEqual([tableKey, []]);
        }
    });

    test("the users table's refusal names no setting, since its name is its declaration's", () =>
    {
        const message = new AuthTableMismatchError("users", TestTableInspections.mismatched("users", ["password_hash"]), null).message;

        expect(message).toContain("declare the users table under another name");
        expect(message).not.toContain("auth.passwords.table");
        expect(message).not.toContain("with the setting");
    });
});
