import { describe, expect, test } from "bun:test";

import { LoggerError } from "@voltis/modules/Logging/Errors/LoggerError";
import { SecretFieldNames } from "@voltis/modules/Logging/Masking/SecretFieldNames";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * Which field names a log treats as secret. Masking hides a field by its
 * name, so a name that is matched too loosely hides harmless fields, and
 * one matched too tightly lets a password through under another spelling.
 * This file pins the two lists apart (a name that is exactly an entry, and
 * a name that contains a word), how names are compared, and that a list
 * holding an entry that names no field is refused as it is read, since an
 * empty word is contained in every name.
 */

function namesOf(namedFields: readonly string[], fieldsContaining: readonly string[] = []): SecretFieldNames
{
    return new SecretFieldNames(namedFields, fieldsContaining);
}

describe("SecretFieldNames", () => {
    describe("a named field", () => {
        test("is secret when its name is exactly an entry", () => {
            expect(namesOf(["token"]).isSecret("token")).toBe(true);
        });

        test.each([
            ["upper case", "API_KEY"],
            ["camel case", "apiKey"],
            ["a hyphen", "api-key"],
            ["upper case with a hyphen", "API-KEY"],
            ["no separator", "apikey"],
            ["separators at each end", "_api_key_"],
        ])("is matched without regard to case, '_' and '-': %s", (_spelling, fieldName) => {
            expect(namesOf(["api_key"]).isSecret(fieldName)).toBe(true);
        });

        test("an entry written in upper case or camel case names the same fields", () => {
            expect(namesOf(["API_KEY"]).isSecret("api_key")).toBe(true);
            expect(namesOf(["apiKey"]).isSecret("api-key")).toBe(true);
        });

        test.each([
            ["a longer name that ends with it", "resetToken"],
            ["a longer name that starts with it", "tokenCount"],
            ["its plural", "tokens"],
            ["a name it is only part of", "x-token-id"],
            ["a shorter name", "toke"],
            ["an empty name", ""],
        ])("is not secret for %s, since only the whole name counts", (_case, fieldName) => {
            expect(namesOf(["token"]).isSecret(fieldName)).toBe(false);
        });

        test("a name that differs by a character other than '_' and '-' is another name", () => {
            const fieldNames = namesOf(["api_key"]);

            expect(fieldNames.isSecret("api.key")).toBe(false);
            expect(fieldNames.isSecret("api key")).toBe(false);
            expect(fieldNames.isSecret("x-api-key")).toBe(false);
        });
    });

    describe("a field containing a word", () => {
        test.each([
            ["the word itself", "password"],
            ["a prefix before it", "newPassword"],
            ["a suffix after it", "passwordHint"],
            ["snake case around it", "user_password_confirmation"],
            ["upper case", "PASSWORD_HASH"],
            ["the word split by a separator", "pass_word"],
        ])("is secret for %s", (_case, fieldName) => {
            expect(namesOf([], ["password"]).isSecret(fieldName)).toBe(true);
        });

        test("is not secret when the word is not in the name", () => {
            const fieldNames = namesOf([], ["password"]);

            expect(fieldNames.isSecret("passwd")).toBe(false);
            expect(fieldNames.isSecret("pass")).toBe(false);
            expect(fieldNames.isSecret("email")).toBe(false);
        });

        test("the two lists are judged apart: a contained word does not make a named entry loose", () => {
            const fieldNames = namesOf(["token"], ["password"]);

            expect(fieldNames.isSecret("token")).toBe(true);
            expect(fieldNames.isSecret("resetToken")).toBe(false);
            expect(fieldNames.isSecret("newPassword")).toBe(true);
        });
    });

    describe("names an object's own machinery uses", () => {
        test.each(["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"])(
            "'%s' is not secret unless a list names it",
            (fieldName) => {
                expect(namesOf(["token"], ["password"]).isSecret(fieldName)).toBe(false);
            }
        );

        test("'constructor' is secret once a list names it", () => {
            expect(namesOf(["constructor"]).isSecret("constructor")).toBe(true);
        });
    });

    describe("namesNothing", () => {
        test("is true when both lists are empty, and no name is then secret", () => {
            const fieldNames = namesOf([], []);

            expect(fieldNames.namesNothing).toBe(true);
            expect(fieldNames.isSecret("password")).toBe(false);
            expect(fieldNames.isSecret("")).toBe(false);
        });

        test("is false when either list holds an entry", () => {
            expect(namesOf(["token"], []).namesNothing).toBe(false);
            expect(namesOf([], ["password"]).namesNothing).toBe(false);
        });
    });

    describe("a list that cannot be read", () => {
        test.each([
            ["an empty entry", ""],
            ["an entry of only '_'", "_"],
            ["an entry of only '-'", "-"],
            ["an entry of only '_' and '-'", "_-_-"],
        ])("a named list holding %s is refused, naming the setting and the entry", (_case, entry) => {
            const refusal = FailureCapture.thrown(() => namesOf(["token", entry]), LoggerError);

            expect(refusal.message).toContain("logging.masking.fields.named");
            expect(refusal.message).toContain(JSON.stringify(entry));
            expect(refusal.message).toContain("names no field");
        });

        test("an empty word in the containing list is refused: it would be contained in every name", () => {
            const refusal = FailureCapture.thrown(() => namesOf(["token"], ["password", ""]), LoggerError);

            expect(refusal.message).toContain("logging.masking.fields.containing");
            expect(refusal.message).toContain("names no field");
        });

        test.each([
            ["a number", 42],
            ["null", null],
            ["undefined", undefined],
            ["an object", { name: "token" }],
            ["a list", ["token"]],
        ])("an entry that is %s is refused as naming no field", (_kind, entry) => {
            // @ts-expect-error — an entry that is not text, as a config file the types do not check may hold.
            const refusal = FailureCapture.thrown(() => namesOf([entry]), LoggerError);

            expect(refusal.message).toContain("logging.masking.fields.named");
            expect(refusal.message).toContain("names no field");
        });

        test.each([
            ["one name as text", "token"],
            ["an object", { token: true }],
            ["null", null],
        ])("a named list that is %s, not a list, is refused naming the setting", (_kind, notAList) => {
            // @ts-expect-error — a setting of the wrong kind, as a config file the types do not check may hold.
            const refusal = FailureCapture.thrown(() => namesOf(notAList), LoggerError);

            expect(refusal.message).toContain("logging.masking.fields.named must be a list of field names");
        });

        test("a containing list that is not a list is refused naming its own setting", () => {
            // @ts-expect-error — a setting of the wrong kind, as a config file the types do not check may hold.
            const refusal = FailureCapture.thrown(() => namesOf(["token"], "password"), LoggerError);

            expect(refusal.message).toContain("logging.masking.fields.containing must be a list of field names");
        });
    });

    describe("lists as they are given", () => {
        test("an entry repeated in a list names the field once, as one entry does", () => {
            expect(namesOf(["token", "TOKEN", "to-ken"]).isSecret("token")).toBe(true);
        });

        test("the lists handed in are not changed", () => {
            const namedFields = Object.freeze(["API_KEY"]);
            const fieldsContaining = Object.freeze(["Pass-Word"]);

            namesOf(namedFields, fieldsContaining);

            expect(namedFields).toEqual(["API_KEY"]);
            expect(fieldsContaining).toEqual(["Pass-Word"]);
        });

        test("a name outside ASCII is compared in lower case too", () => {
            expect(namesOf(["GEHEIMSCHLÜSSEL"]).isSecret("geheimschlüssel")).toBe(true);
            expect(namesOf(["🔑"]).isSecret("🔑")).toBe(true);
        });

        test("a very long name is judged like any other", () => {
            const longName = `${"x".repeat(100_000)}password`;

            expect(namesOf([], ["password"]).isSecret(longName)).toBe(true);
            expect(namesOf(["password"]).isSecret(longName)).toBe(false);
        });
    });
});
