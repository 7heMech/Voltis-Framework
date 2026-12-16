import { describe, expect, test } from "bun:test";
import { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The users tables the Auth module's suites configure it with. Each form
 * must hold every column the framework requires, so `Auth.configure()`
 * takes it, and a row the fake database holds must be keyed as Postgres
 * stores it, or the fake answers a select with nothing. The casts it
 * holds hand values on untouched.
 */

const FRAMEWORK_COLUMN_NAMES: readonly string[] = ["id", "email", "password_hash", "email_verified_at", "sessions_invalidated_stamp"];

function columnNamesOf(usersTable: { readonly $definition: { readonly columns: readonly { readonly columnName: string }[] } }): readonly string[]
{
    return usersTable.$definition.columns.map((column) => column.columnName);
}

describe("TestUsersTable — the forms of the table", () =>
{
    test.each([
        ["bigint", TestUsersTable.bigint],
        ["uuid", TestUsersTable.uuid],
        ["withSoftDeletes", TestUsersTable.withSoftDeletes],
        ["withDocuments", TestUsersTable.withDocuments],
    ])("the %s form is named users and holds every framework column beside the app's own", (_form, usersTable) =>
    {
        expect(usersTable.$name).toBe(TestUsersTable.TABLE_NAME);
        expect(columnNamesOf(usersTable)).toEqual(expect.arrayContaining([...FRAMEWORK_COLUMN_NAMES, "first_name", "last_name", "created_at", "updated_at"]));
    });

    test("the uuid form's key is a uuid and the bigint form's is not, so a case can match the session's key type", () =>
    {
        const keyOf = (usersTable: typeof TestUsersTable.bigint | typeof TestUsersTable.uuid): string =>
        {
            const idColumn = usersTable.$definition.columns.find((column) => column.columnName === "id");

            return String(idColumn?.definition.sqlType);
        };

        expect(keyOf(TestUsersTable.uuid)).toBe("uuid");
        expect(keyOf(TestUsersTable.bigint)).not.toBe("uuid");
        expect(TestUsersTable.withKey(UserIdType.Uuid)).toBe(TestUsersTable.uuid);
        expect(TestUsersTable.withKey(UserIdType.Bigint)).toBe(TestUsersTable.bigint);
    });

    test("the documents form adds a jsonb document and bytea bytes, each nullable, which no other form has", () =>
    {
        const sqlTypeOf = (columnName: string): string | undefined => TestUsersTable.withDocuments.$definition.columns
            .find((column) => column.columnName === columnName)?.definition.sqlType;

        expect([sqlTypeOf("preferences"), sqlTypeOf("avatar")]).toEqual(["jsonb", "bytea"]);
        expect(columnNamesOf(TestUsersTable.bigint)).not.toContain("preferences");
        expect(columnNamesOf(TestUsersTable.bigint)).not.toContain("avatar");
    });

    test("only the soft-delete form keeps deleted users, so a case about retired users names it", () =>
    {
        expect(TestUsersTable.withSoftDeletes.$definition.softDeleteColumn).toBe("deletedAt");
        expect(TestUsersTable.bigint.$definition.softDeleteColumn).toBeNull();
        expect(TestUsersTable.uuid.$definition.softDeleteColumn).toBeNull();
    });
});

describe("TestUsersTable.heldRow() — a row as the fake database holds it", () =>
{
    test("is keyed by column name as Postgres stores it, with a verified user, no password and the stored stamp by default", () =>
    {
        expect(TestUsersTable.heldRow()).toEqual({
            id: 1,
            email: "ada@example.test",
            password_hash: null,
            email_verified_at: TestUsersTable.STORED_AT,
            sessions_invalidated_stamp: TestUsersTable.STORED_STAMP,
            first_name: "Ada",
            last_name: null,
            created_at: TestUsersTable.STORED_AT,
            updated_at: TestUsersTable.STORED_AT,
        });
    });

    test("takes each value a case names, an unverified address among them, and holds no deleted_at unless asked", () =>
    {
        const retiredAt = Instant.fromIso("2026-11-17T08:00:00.000Z");
        const unverified = TestUsersTable.heldRow({ id: 7, email: "grace@example.test", emailVerifiedAt: null, passwordHash: "$argon2id$stored" });
        const retired = TestUsersTable.heldRow({ deletedAt: retiredAt });

        expect(unverified).toMatchObject({ id: 7, email: "grace@example.test", email_verified_at: null, password_hash: "$argon2id$stored" });
        expect(Object.hasOwn(unverified, "deleted_at")).toBe(false);
        expect(retired["deleted_at"]).toBe(retiredAt);
    });

    test("holds the documents form's cells only when a case names them, each as given", () =>
    {
        const avatar = new Uint8Array([0, 255, 7]);
        const preferences = { theme: "dark", panels: [{ name: "inbox", isOpen: true }] };
        const withDocuments = TestUsersTable.heldRow({ preferences: preferences, avatar: avatar });

        expect([withDocuments["preferences"], withDocuments["avatar"]]).toEqual([preferences, avatar]);
        expect(Object.hasOwn(TestUsersTable.heldRow(), "preferences")).toBe(false);
        expect(Object.hasOwn(TestUsersTable.heldRow(), "avatar")).toBe(false);
    });
});

describe("TestUsersTable — the casts between the table's types and the module's", () =>
{
    test("newUser() hands the same values on, untouched", () =>
    {
        const values = { email: "ada@example.test", firstName: "Ada", password: "correct horse" };

        expect(TestUsersTable.newUser(values)).toBe(values as never);
    });

    test("rowOf() reads a user the module handed back, and fails loud when it handed back none", () =>
    {
        const user = TestUsersTable.appBuiltUser({ id: 1, email: "ada@example.test" });

        expect(TestUsersTable.rowOf(user).email).toBe("ada@example.test");
        expect(() => TestUsersTable.rowOf(null)).toThrow("the module handed back no user");
    });

    test("rowWithDocumentsOf() reads the documents form's cells, and fails loud when the module handed back no user", () =>
    {
        const user = TestUsersTable.appBuiltUser({ id: 1, preferences: { theme: "dark", panels: [] }, avatar: null });

        expect(TestUsersTable.rowWithDocumentsOf(user).preferences).toEqual({ theme: "dark", panels: [] });
        expect(() => TestUsersTable.rowWithDocumentsOf(null)).toThrow("the module handed back no user");
    });

    test("appBuiltUser() hands the object a case built on as a user, untouched", () =>
    {
        const properties = { id: 1 };

        expect(TestUsersTable.appBuiltUser(properties)).toBe(properties as never);
    });
});
