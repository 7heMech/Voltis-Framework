import { describe, expect, test } from "bun:test";
import { AuthMailKind } from "#voltis/modules/Auth/Enums/AuthMailKind";
import { UserIdType } from "#voltis/modules/Auth/Enums/UserIdType";
import { AuthError } from "#voltis/modules/Auth/Errors/AuthError";
import { AuthMailRequestError } from "#voltis/modules/Auth/Errors/AuthMailRequestError";
import { AuthDatabaseSource } from "#voltis/modules/Auth/Internal/AuthDatabaseSource";
import { AuthValueDomain } from "#voltis/modules/Auth/Internal/AuthValueDomain";
import { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import { SendAuthMailRequestReader } from "#voltis/modules/Auth/Internal/SendAuthMailRequestReader";
import type { UsersTable } from "#voltis/modules/Auth/Internal/UsersTable";
import type { AuthMailRequestField } from "#voltis/modules/Auth/Types/AuthMailRequestField";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The payload of a queued auth email, read as untrusted. A queue's rows
 * are kept outside the process, so a row someone altered must never be
 * acted on, and nothing in it but what the framework queues may reach
 * the sender.
 *
 * These cases pin what the reader accepts and rebuilds (the kind and the
 * user's id, and for the notice of a changed address the two addresses
 * and the time), and, one table for each field, every value out of that
 * field's domain, each refused as `AuthMailRequestError` naming that
 * field and never repeating what it held.
 */

/** A uuid key the uuid users table can hold. */
const UUID_USER_ID = "0b9c5d42-3e1f-4a6b-8c7d-9e0f1a2b3c4d";

/** A time a notice can carry: when the clock of the auth suites stands. */
const CHANGED_AT_MS = TestUsersTable.STORED_AT.toEpochMilliseconds();

/** An address of 254 bytes, the most an address may have, whose every label is short enough. */
const LONGEST_ADDRESS = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(56)}.test`;

/** An address of 255 bytes, one over the most, whose every label is still short enough. */
const ADDRESS_ONE_BYTE_TOO_LONG = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.test`;

/** The kinds whose request is a kind and a user's id, and nothing more. */
const KINDS_WITHOUT_ADDRESSES = [
    AuthMailKind.PasswordReset,
    AuthMailKind.FirstPassword,
    AuthMailKind.EmailVerification,
    AuthMailKind.MagicLink,
    AuthMailKind.EmailChangeCode,
] as const;

/** The users table with the key `userIdType`, as the Auth module reads it once the app has configured it. */
function usersTableWithKey(userIdType: UserIdType): UsersTable
{
    const configuredAuth = new ConfiguredAuth(new AuthDatabaseSource(createTestServiceContainer()), userIdType);

    configuredAuth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.withKey(userIdType)) });

    return configuredAuth.usersTable("The queued auth email's payload");
}

const bigintUsers = usersTableWithKey(UserIdType.Bigint);
const uuidUsers = usersTableWithKey(UserIdType.Uuid);

/** The payload the framework queues for the notice of a changed address. */
function noticePayload(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown>
{
    return {
        kind: AuthMailKind.EmailChangeNotice,
        userId: 1,
        previousEmail: "ada@example.test",
        newEmail: "ada@new.example.test",
        changedAtMs: CHANGED_AT_MS,
        ...overrides,
    };
}

/** `payload` with `fieldName` taken out, as a row that never held that field. */
function withoutField(payload: Readonly<Record<string, unknown>>, fieldName: string): Record<string, unknown>
{
    return Object.fromEntries(Object.entries(payload).filter(([key]) => key !== fieldName));
}

/** The refusal reading `payload` over the `bigint` users table throws. */
function refusalOf(payload: unknown, usersTable: UsersTable = bigintUsers): AuthMailRequestError
{
    return FailureCapture.thrown(() => SendAuthMailRequestReader.read(payload, usersTable), AuthMailRequestError);
}

/** The field the refusal of `payload` names. */
function refusedFieldOf(payload: unknown, usersTable: UsersTable = bigintUsers): AuthMailRequestField
{
    return refusalOf(payload, usersTable).field;
}

describe("SendAuthMailRequestReader — a payload the framework queues", () =>
{
    test.each(KINDS_WITHOUT_ADDRESSES.map((kind) => [kind] as const))("a %s request is read as its kind and the user's id", (kind) =>
    {
        expect(SendAuthMailRequestReader.read({ kind: kind, userId: 1 }, bigintUsers)).toEqual({ kind: kind, userId: 1 });
    });

    test("a notice of a changed address is read with both addresses and the time of the change", () =>
    {
        expect(SendAuthMailRequestReader.read(noticePayload(), bigintUsers)).toEqual({
            kind: AuthMailKind.EmailChangeNotice,
            userId: 1,
            previousEmail: "ada@example.test",
            newEmail: "ada@new.example.test",
            changedAtMs: CHANGED_AT_MS,
        });
    });

    test("keys the framework never queues are left behind, so a token, code or link planted in the row never reaches the sender", () =>
    {
        const plantedSecrets = { token: "planted-token", code: "K7QM-4XTP", link: "https://evil.test/reset", resetUrl: "https://evil.test" };

        const resetRequest = SendAuthMailRequestReader.read({ kind: AuthMailKind.PasswordReset, userId: 1, ...plantedSecrets }, bigintUsers);
        const noticeRequest = SendAuthMailRequestReader.read(noticePayload(plantedSecrets), bigintUsers);

        expect(Object.keys(resetRequest).sort()).toEqual(["kind", "userId"]);
        expect(Object.keys(noticeRequest).sort()).toEqual(["changedAtMs", "kind", "newEmail", "previousEmail", "userId"]);
    });

    test("each address of a notice is read trimmed, as every address a user has is read", () =>
    {
        const request = SendAuthMailRequestReader.read(
            noticePayload({ previousEmail: "  ada@example.test\t", newEmail: "\nada@new.example.test " }),
            bigintUsers
        );

        expect(request).toMatchObject({ previousEmail: "ada@example.test", newEmail: "ada@new.example.test" });
    });

    test("an address keeps the letter case it was queued with, as every address a user has keeps it", () =>
    {
        expect(SendAuthMailRequestReader.read(noticePayload({ previousEmail: "Ada.Lovelace@Example.TEST" }), bigintUsers))
            .toMatchObject({ previousEmail: "Ada.Lovelace@Example.TEST" });
    });

    test("an address of 254 bytes, the most an address may have, is read as it is", () =>
    {
        expect(LONGEST_ADDRESS).toHaveLength(254);
        expect(SendAuthMailRequestReader.read(noticePayload({ previousEmail: LONGEST_ADDRESS }), bigintUsers))
            .toMatchObject({ previousEmail: LONGEST_ADDRESS });
    });

    test.each([
        ["the start of the Unix epoch", 0],
        ["the latest moment an Instant can hold", AuthValueDomain.MAXIMUM_EPOCH_MS],
    ])("a time of change at %s is read as it is", (_description, changedAtMs) =>
    {
        expect(SendAuthMailRequestReader.read(noticePayload({ changedAtMs: changedAtMs }), bigintUsers)).toMatchObject({ changedAtMs: changedAtMs });
    });

    test.each([
        ["a number", 1],
        ["text, as a bigint key can be written", "42"],
        ["the largest bigint key, as text", "9223372036854775807"],
        ["the largest integer a number holds exactly", Number.MAX_SAFE_INTEGER],
    ])("a user id the bigint key can hold, as %s, is read as it was queued", (_description, userId) =>
    {
        expect(SendAuthMailRequestReader.read({ kind: AuthMailKind.MagicLink, userId: userId }, bigintUsers)).toEqual({
            kind: AuthMailKind.MagicLink,
            userId: userId,
        });
    });

    test.each([
        ["in lower case", UUID_USER_ID],
        ["in capitals", UUID_USER_ID.toUpperCase()],
    ])("a user id the uuid key can hold, %s, is read as it was queued", (_description, userId) =>
    {
        expect(SendAuthMailRequestReader.read({ kind: AuthMailKind.MagicLink, userId: userId }, uuidUsers)).toEqual({
            kind: AuthMailKind.MagicLink,
            userId: userId,
        });
    });
});

describe("SendAuthMailRequestReader — a payload that is not what the framework queues is never acted on", () =>
{
    test.each([
        ["null", null],
        ["undefined", undefined],
        ["text", "password-reset"],
        ["a number", 1],
        ["true", true],
        ["an array", [AuthMailKind.PasswordReset, 1]],
    ])("a payload that is %s, not an object, is refused naming the payload", (_description, payload) =>
    {
        expect(refusedFieldOf(payload)).toBe("payload");
    });

    test.each([
        ["missing", withoutField({ kind: AuthMailKind.PasswordReset, userId: 1 }, "kind")],
        ["a kind written with an underscore", { kind: "password_reset", userId: 1 }],
        ["a kind in capitals", { kind: "PASSWORD-RESET", userId: 1 }],
        ["a kind with a space before it", { kind: " password-reset", userId: 1 }],
        ["a number", { kind: 1, userId: 1 }],
        ["null", { kind: null, userId: 1 }],
        ["an object", { kind: { kind: AuthMailKind.PasswordReset }, userId: 1 }],
    ])("a kind that is %s names no auth email, and is refused naming the kind", (_description, payload) =>
    {
        expect(refusedFieldOf(payload)).toBe("kind");
    });

    test("a kind the payload inherits from its prototype, and does not hold itself, is refused naming the kind", () =>
    {
        const payload: Record<string, unknown> = Object.create({ kind: AuthMailKind.PasswordReset });

        payload["userId"] = 1;

        expect(refusedFieldOf(payload)).toBe("kind");
    });

    test("a user id the payload inherits from its prototype, and does not hold itself, is refused naming the user id", () =>
    {
        const payload: Record<string, unknown> = Object.create({ userId: 1 });

        payload["kind"] = AuthMailKind.PasswordReset;

        expect(refusedFieldOf(payload)).toBe("userId");
    });

    test.each([
        ["missing", undefined],
        ["a fraction", 1.5],
        ["one past the largest bigint key, as text", "9223372036854775808"],
        ["not a number", Number.NaN],
        ["infinite", Number.POSITIVE_INFINITY],
        ["text that is not a number", "ada"],
        ["empty text", ""],
        ["null", null],
        ["true", true],
        ["an object", { id: 1 }],
        ["an array", [1]],
        ["a uuid", UUID_USER_ID],
    ])("a user id the bigint key cannot hold, %s, is refused naming the user id", (_description, userId) =>
    {
        const payload = userId === undefined ? { kind: AuthMailKind.PasswordReset } : { kind: AuthMailKind.PasswordReset, userId: userId };

        expect(refusedFieldOf(payload)).toBe("userId");
    });

    test.each([
        ["a number", 1],
        ["text that is not a uuid", "ada"],
        ["a uuid one character short", UUID_USER_ID.slice(0, -1)],
        ["null", null],
    ])("a user id the uuid key cannot hold, %s, is refused naming the user id", (_description, userId) =>
    {
        expect(refusedFieldOf({ kind: AuthMailKind.PasswordReset, userId: userId }, uuidUsers)).toBe("userId");
    });

    test("the kind is judged before the user id, so a payload wrong in both is refused naming the kind", () =>
    {
        expect(refusedFieldOf({ kind: "no-such-email", userId: "ada" })).toBe("kind");
    });

    test("the user id is judged before a notice's addresses, so a notice wrong in both is refused naming the user id", () =>
    {
        expect(refusedFieldOf(noticePayload({ userId: "ada", previousEmail: "not an address" }))).toBe("userId");
    });

    test.each([
        ["missing", withoutField(noticePayload(), "previousEmail")],
        ["not text", noticePayload({ previousEmail: 42 })],
        ["not an address", noticePayload({ previousEmail: "not an address" })],
        ["empty", noticePayload({ previousEmail: "" })],
        ["one byte over the most an address may have", noticePayload({ previousEmail: ADDRESS_ONE_BYTE_TOO_LONG })],
        ["an address with a letter outside ASCII", noticePayload({ previousEmail: "ad\u00E9@example.test" })],
        ["an address with a control character", noticePayload({ previousEmail: "ada\x00@example.test" })],
        ["an address with a lone surrogate", noticePayload({ previousEmail: "ada\uD800@example.test" })],
    ])("a notice whose previous address is %s is refused naming that field, since the notice would be sent to it", (_description, payload) =>
    {
        expect(refusedFieldOf(payload)).toBe("previousEmail");
    });

    test.each([
        ["missing", withoutField(noticePayload(), "newEmail")],
        ["not text", noticePayload({ newEmail: ["ada@new.example.test"] })],
        ["not an address", noticePayload({ newEmail: "ada at new.example.test" })],
        ["one byte over the most an address may have", noticePayload({ newEmail: ADDRESS_ONE_BYTE_TOO_LONG })],
    ])("a notice whose new address is %s is refused naming that field", (_description, payload) =>
    {
        expect(refusedFieldOf(payload)).toBe("newEmail");
    });

    test.each([
        ["missing", withoutField(noticePayload(), "changedAtMs")],
        ["the time written as text", noticePayload({ changedAtMs: String(CHANGED_AT_MS) })],
        ["before the Unix epoch", noticePayload({ changedAtMs: -1 })],
        ["a fraction of a millisecond", noticePayload({ changedAtMs: 1.5 })],
        ["not a number", noticePayload({ changedAtMs: Number.NaN })],
        ["infinite", noticePayload({ changedAtMs: Number.POSITIVE_INFINITY })],
        ["past the latest moment an Instant can hold", noticePayload({ changedAtMs: AuthValueDomain.MAXIMUM_EPOCH_MS + 1 })],
        ["past the integers a number holds exactly", noticePayload({ changedAtMs: 2 ** 53 })],
    ])("a notice whose time of change is %s is refused naming that field", (_description, payload) =>
    {
        expect(refusedFieldOf(payload)).toBe("changedAtMs");
    });

    test("the refusal names the field it could not use and never repeats what the field held", () =>
    {
        const heldValue = "attacker-chosen-value@evil.test";

        const userIdRefusal = refusalOf({ kind: AuthMailKind.PasswordReset, userId: heldValue });
        const addressRefusal = refusalOf(noticePayload({ newEmail: `${heldValue} ` + "x".repeat(300) }));

        expect(userIdRefusal.message).toContain("userId");
        expect(userIdRefusal.message).not.toContain(heldValue);
        expect(addressRefusal.message).toContain("newEmail");
        expect(addressRefusal.message).not.toContain(heldValue);
    });

    test("the refusal is one of the Auth module's errors, with a code of its own a handler can branch on", () =>
    {
        const refusal = refusalOf({ kind: AuthMailKind.PasswordReset, userId: null });

        expect(refusal).toBeInstanceOf(AuthError);
        expect(refusal.code).toBe("auth-mail-request-invalid");
        expect(refusal.name).toBe("AuthMailRequestError");
    });
});
