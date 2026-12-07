import { describe, expect, test } from "bun:test";

import { InvalidNewUserError } from "@voltis/modules/Auth/Errors/InvalidNewUserError";
import { ReservedUserColumnError } from "@voltis/modules/Auth/Errors/ReservedUserColumnError";
import { UnknownUserColumnError } from "@voltis/modules/Auth/Errors/UnknownUserColumnError";
import { NewUserInputReader } from "@voltis/modules/Auth/Internal/NewUserInputReader";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * What `Auth.createUser()` was given, judged before any SQL. An object
 * spread from a request's body can carry anything, so the framework's
 * own columns are refused, a key that is no column is refused, and only
 * the object's own keys are read: a request must never set its own id,
 * password hash, verified state or sessions stamp, and a stray field
 * must never reach the database. Every refusal is pinned by its class
 * and the field or column it names, and none repeats an address or a
 * password it was given.
 */

const USERS: TableDefinition = TestUsersTable.bigint.$definition as unknown as TableDefinition;

const PASSWORD = "correct horse battery staple";

function read(input: unknown): ReturnType<typeof NewUserInputReader.read>
{
    return NewUserInputReader.read(input, USERS);
}

function refusalOf<ErrorType extends Error>(input: unknown, errorClass: abstract new (...constructorArguments: never[]) => ErrorType): ErrorType
{
    return FailureCapture.thrown(() => read(input), errorClass);
}

describe("NewUserInputReader — what it takes", () =>
{
    test("the address, trimmed, the password as given, and every other key as a column of the app's own", () =>
    {
        expect(read({ email: "  ada@example.test ", password: PASSWORD, firstName: "Ada", lastName: null })).toEqual({
            emailAddress: "ada@example.test",
            password: PASSWORD,
            ownColumnValues: { firstName: "Ada", lastName: null },
        });
    });

    test("a password left out, or given as undefined, makes an account with no password", () =>
    {
        expect(read({ email: "ada@example.test", firstName: "Ada" }).password).toBeNull();
        expect(read({ email: "ada@example.test", password: undefined, firstName: "Ada" }).password).toBeNull();
    });

    test.each([
        ["spaces at each end, which are kept: a password is never trimmed", `  ${PASSWORD}  `],
        ["a composed e with an acute accent", "café-password"],
        ["the same letter decomposed, kept as typed for the hash to normalise", "café-password"],
        ["a full-width letter", "ａbc-password"],
        ["ten thousand characters", "p".repeat(10_000)],
        ["an emoji", "pass-\u{1F642}-word"],
    ])("a password with %s is kept exactly as given", (_label, password) =>
    {
        expect(read({ email: "ada@example.test", password: password }).password).toBe(password);
    });

    test("a column of the app's own is taken whatever its name, since the table declares it: the app guards its own columns", () =>
    {
        expect(read({ email: "ada@example.test", firstName: "Ada" }).ownColumnValues).toEqual({ firstName: "Ada" });
    });

    test("the address and the password are never carried among the app's own column values", () =>
    {
        const { ownColumnValues } = read({ email: "ada@example.test", password: PASSWORD, firstName: "Ada" });

        expect(Object.keys(ownColumnValues)).toEqual(["firstName"]);
    });
});

describe("NewUserInputReader — the framework's own columns never come from input", () =>
{
    test.each([
        ["id", 999, "Leave it out: it is filled in when the user is made."],
        ["passwordHash", "$argon2id$forged", "Pass the plain password as `password`, which createUser() hashes."],
        ["emailVerifiedAt", "2026-01-01T00:00:00Z", "To mark the address verified, pass `{ emailVerified: true }` as the second argument."],
        ["sessionsInvalidatedStamp", "fixed-stamp", "Leave it out: it is filled in when the user is made."],
    ] as const)("%s in the input is refused before anything else is read, with what to do in its place", (columnName, value, advice) =>
    {
        const refusal = refusalOf({ email: "ada@example.test", firstName: "Ada", [columnName]: value }, ReservedUserColumnError);

        expect(refusal.columnName).toBe(columnName);
        expect(refusal.message).toContain(`was given '${columnName}', a column only the framework sets.`);
        expect(refusal.message).toContain(advice);
        expect(refusal.message).not.toContain(String(value));
    });

    test("a reserved column is refused even with a valid address and password beside it, so it cannot ride along with a good sign-up", () =>
    {
        expect(refusalOf({ email: "ada@example.test", password: PASSWORD, emailVerifiedAt: null }, ReservedUserColumnError).columnName)
            .toBe("emailVerifiedAt");
    });

    test("a reserved column held only on the prototype is not read, so it is neither refused nor taken", () =>
    {
        const input = Object.assign(Object.create({ passwordHash: "$argon2id$forged", id: 1 }) as object, { email: "ada@example.test" });

        expect(read(input)).toEqual({ emailAddress: "ada@example.test", password: null, ownColumnValues: {} });
    });
});

describe("NewUserInputReader — a key that is not a column of the users table", () =>
{
    test("a stray form field is refused, naming the key when it is written like a column's name", () =>
    {
        const refusal = refusalOf({ email: "ada@example.test", isAdmin: true }, UnknownUserColumnError);

        expect(refusal.key).toBe("isAdmin");
        expect(refusal.message).toContain("was given the key 'isAdmin', which is not a column of the users table.");
    });

    test("a column's SQL name is not its property, so first_name is refused where firstName is taken", () =>
    {
        expect(refusalOf({ email: "ada@example.test", first_name: "Ada" }, UnknownUserColumnError).key).toBe("first_name");
    });

    test.each([
        ["holding a space", "is admin"],
        ["holding a line break", "role\nX-Injected: 1"],
        ["holding a quote", "role'; drop table users; --"],
        ["beginning with a digit", "1role"],
        ["of 64 characters", "k".repeat(64)],
        ["holding a letter outside ASCII", "rôle"],
    ])("a key %s is refused without repeating it, since it may be text a visitor sent", (_label, key) =>
    {
        const refusal = refusalOf({ email: "ada@example.test", [key]: "x" }, UnknownUserColumnError);

        expect(refusal.key).toBeNull();
        expect(refusal.message).toContain("a key that is not written like a column's name");
        expect(refusal.message).not.toContain(key);
    });

    test("an own __proto__ key, as JSON.parse makes one, is refused as a key that is no column, and pollutes nothing", () =>
    {
        const input: unknown = JSON.parse('{"email":"ada@example.test","__proto__":{"isAdmin":true}}');
        const refusal = refusalOf(input, UnknownUserColumnError);

        expect(refusal.key).toBe("__proto__");
        expect(Reflect.get({}, "isAdmin")).toBeUndefined();
    });

    test("a key that is no column, held only on the prototype, is not read", () =>
    {
        const input = Object.assign(Object.create({ isAdmin: true }) as object, { email: "ada@example.test", firstName: "Ada" });

        expect(read(input).ownColumnValues).toEqual({ firstName: "Ada" });
    });
});

describe("NewUserInputReader — the input and the address", () =>
{
    test.each([
        ["null", null],
        ["undefined", undefined],
        ["text", "ada@example.test"],
        ["a number", 7],
        ["an array", [{ email: "ada@example.test" }]],
    ])("an input that is %s is refused as a whole", (_label, input) =>
    {
        const refusal = refusalOf(input, InvalidNewUserError);

        expect(refusal.field).toBe("input");
        expect(refusal.message).toContain("it takes one object holding the new user's values.");
    });

    test.each([
        ["left out", {}],
        ["not text", { email: 42 }],
        ["empty", { email: "" }],
        ["of 255 bytes", { email: `${"a".repeat(242)}@example.test` }],
        ["holding a line break", { email: "ada@example.test\nBcc: eve@example.test" }],
        ["holding a NUL", { email: "ada\x00@example.test" }],
        ["holding a letter outside ASCII", { email: "émile@example.test" }],
        ["holding a lone surrogate", { email: "ada\uD83D@example.test" }],
    ])("an address %s is refused as the email field, and the message never repeats it", (_label, input) =>
    {
        const refusal = refusalOf({ ...input, firstName: "Ada" }, InvalidNewUserError);

        expect(refusal.field).toBe("email");
        expect(refusal.message).toContain("`email` must be an email address");
        expect(refusal.message).not.toContain("example.test");
    });

    test("an address held only on the prototype is not read, so the input has none", () =>
    {
        const input = Object.assign(Object.create({ email: "ada@example.test" }) as object, { firstName: "Ada" });

        expect(refusalOf(input, InvalidNewUserError).field).toBe("email");
    });

    test("an address of exactly 254 bytes is taken", () =>
    {
        const address = `${"a".repeat(241)}@example.test`;

        expect(read({ email: address }).emailAddress).toBe(address);
    });
});

describe("NewUserInputReader — the password", () =>
{
    test.each([
        ["empty", "", null],
        ["a number", 87_654_321, "87654321"],
        ["null", null, null],
        ["an object", { value: "SECRET-IN-AN-OBJECT" }, "SECRET-IN-AN-OBJECT"],
        ["a lone high surrogate, which has no UTF-8 form and would hash as every other such password", "SECRET-HIGH\uD83D", "SECRET-HIGH"],
        ["a lone low surrogate", "SECRET-LOW\uDE42", "SECRET-LOW"],
    ])("a password that is %s is refused as the password field, with no password in the message", (_label, password, neverRepeated) =>
    {
        const refusal = refusalOf({ email: "ada@example.test", password: password }, InvalidNewUserError);

        expect(refusal.field).toBe("password");
        expect(refusal.message).toContain("`password` must be well-formed text that is not empty");

        if (neverRepeated !== null)
        {
            expect(refusal.message).not.toContain(neverRepeated);
        }
    });

    test("a password held only on the prototype is not read, so the account is made with none", () =>
    {
        const input = Object.assign(Object.create({ password: PASSWORD }) as object, { email: "ada@example.test" });

        expect(read(input).password).toBeNull();
    });
});

describe("NewUserInputReader — the order of its checks", () =>
{
    test("a reserved column is refused before the address is judged, so no address is looked at in a refused input", () =>
    {
        expect(refusalOf({ email: "not an address", id: 1 }, ReservedUserColumnError).columnName).toBe("id");
    });

    test("a key that is no column is refused before the password is judged", () =>
    {
        expect(refusalOf({ email: "ada@example.test", password: "", isAdmin: true }, UnknownUserColumnError).key).toBe("isAdmin");
    });
});
