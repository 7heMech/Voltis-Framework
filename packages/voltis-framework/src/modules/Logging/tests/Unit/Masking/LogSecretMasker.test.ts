import { describe, expect, test } from "bun:test";

import { LoggerError } from "#voltis/modules/Logging/Errors/LoggerError";
import { LogValueNormaliser } from "#voltis/modules/Logging/Formatters/LogValueNormaliser";
import type { NormalisedLogRecord, SerialisedException } from "#voltis/modules/Logging/Formatters/LogValueNormaliser";
import { LogSecretMasker } from "#voltis/modules/Logging/Masking/LogSecretMasker";
import { SecretTextMasker } from "#voltis/modules/Logging/Masking/SecretTextMasker";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * What a log hides in a record's written values. A field logged by
 * mistake, or an error a library threw with a request's credentials on
 * it, must not reach an output, at whatever depth it sits. This file pins
 * what the masker replaces (a secret-named field, the value after a
 * secret name in a header list or a `Map`, the secrets inside strings, and
 * all of these inside an error), what it leaves alone, the rules a new
 * app starts with, and that the values handed in are never changed.
 */

const HIDDEN = LogSecretMasker.HIDDEN_VALUE;

/** The values of `logged` as a log writes them: what the masker is always handed. */
function written(logged: Readonly<Record<string, unknown>>): NormalisedLogRecord
{
    return LogValueNormaliser.normaliseRecord(logged);
}

function maskerWith(rules: { named?: readonly string[]; containing?: readonly string[]; text?: boolean }): LogSecretMasker
{
    return new LogSecretMasker({
        namedFields: rules.named ?? [],
        fieldsContaining: rules.containing ?? [],
        masksSecretsInText: rules.text ?? false,
    });
}

/** Freezes a written value at every depth, so a masker that changed it in place would throw. */
function deepFrozen<ValueType>(value: ValueType): ValueType
{
    if (typeof value === "object" && value !== null)
    {
        for (const nested of Object.values(value))
        {
            deepFrozen(nested);
        }

        Object.freeze(value);
    }

    return value;
}

class PaymentRefusedError extends Error
{
    public readonly headers = { Authorization: "Bearer abc.def.ghi", Accept: "application/json" };
    public readonly attempt = 3;

    public constructor(message: string, options?: ErrorOptions)
    {
        super(message, options);
        this.name = "PaymentRefusedError";
    }
}

describe("LogSecretMasker", () => {
    test("a hidden value is written as the text masker's own placeholder", () => {
        expect(HIDDEN).toBe("[hidden]");
        expect(HIDDEN).toBe(SecretTextMasker.HIDDEN_VALUE);
    });

    describe("a field with a secret name", () => {
        test("is replaced at the top of a record, and its siblings are kept", () => {
            const masked = maskerWith({ named: ["token"] }).maskRecord(written({ userId: 42, token: "tok_1", note: "kept" }));

            expect(masked).toEqual({ userId: 42, token: HIDDEN, note: "kept" });
        });

        test("is replaced at any depth, inside objects and inside lists", () => {
            const masked = maskerWith({ named: ["token"] }).maskRecord(written({
                card: { last4: "4242", token: "tok_1" },
                attempts: [{ token: "tok_2", ok: false }, { nested: [{ token: "tok_3" }] }],
            }));

            expect(masked).toEqual({
                card: { last4: "4242", token: HIDDEN },
                attempts: [{ token: HIDDEN, ok: false }, { nested: [{ token: HIDDEN }] }],
            });
        });

        test.each([
            ["a string", "tok_1"],
            ["an empty string", ""],
            ["a number", 12345],
            ["zero", 0],
            ["true", true],
            ["false", false],
            ["an object", { value: "tok_1", expires: 3600 }],
            ["a list", ["tok_1", "tok_2"]],
        ])("has its whole value replaced when the value is %s", (_kind, value) => {
            expect(maskerWith({ named: ["token"] }).maskRecord(written({ token: value }))).toEqual({ token: HIDDEN });
        });

        test("a null value stays null, since there is nothing to hide", () => {
            expect(maskerWith({ named: ["token"] }).maskRecord(written({ token: null }))).toEqual({ token: null });
        });

        test("is matched by the containing list as well as the named one", () => {
            const masked = maskerWith({ named: ["token"], containing: ["password"] }).maskRecord(written({
                newPassword: "hunter2",
                resetToken: "kept, since only the whole name 'token' is named",
            }));

            expect(masked).toEqual({ newPassword: HIDDEN, resetToken: "kept, since only the whole name 'token' is named" });
        });

        test("a class instance's fields are judged like any object's", () => {
            class Session
            {
                public readonly token = "tok_1";
                public readonly userId = 7;
            }

            expect(maskerWith({ named: ["token"] }).maskRecord(written({ session: new Session() }))).toEqual({
                session: { "@class": "Session", token: HIDDEN, userId: 7 },
            });
        });

        test("a field named __proto__ in parsed JSON is kept as a field, and changes no prototype", () => {
            const parsed = JSON.parse(`{"__proto__":{"token":"tok_1","polluted":true},"safe":1}`) as NormalisedLogRecord;
            const masked = maskerWith({ named: ["token"] }).maskRecord(parsed);

            expect(Object.getPrototypeOf(masked)).toBe(Object.prototype);
            expect(Object.keys(masked)).toEqual(["__proto__", "safe"]);
            expect(Reflect.getOwnPropertyDescriptor(masked, "__proto__")?.value).toEqual({ token: HIDDEN, polluted: true });
            expect(Reflect.get({}, "polluted")).toBeUndefined();
        });
    });

    describe("a list of names each followed by its value", () => {
        test.each(["rawHeaders", "rawTrailers"])("under %s, the value after each secret name is replaced", (fieldName) => {
            const masked = maskerWith({ named: ["authorization", "cookie"] }).maskRecord(written({
                [fieldName]: ["Host", "pay.example", "Authorization", "Basic dXNlcjpwYXNz", "Cookie", "sid=abc123", "Accept", "*/*"],
            }));

            expect(masked).toEqual({
                [fieldName]: ["Host", "pay.example", "Authorization", HIDDEN, "Cookie", HIDDEN, "Accept", "*/*"],
            });
        });

        test("a secret name at the end of the list, with no value after it, is kept", () => {
            expect(maskerWith({ named: ["cookie"] }).maskRecord(written({ rawHeaders: ["Host", "a", "Cookie"] }))).toEqual({
                rawHeaders: ["Host", "a", "Cookie"],
            });
        });

        test("a null after a secret name stays null, and an item that is no text is masked as any value is", () => {
            const masked = maskerWith({ named: ["cookie", "token"] }).maskRecord(written({
                rawHeaders: ["Cookie", null, 42, { token: "tok_1" }],
            }));

            expect(masked).toEqual({ rawHeaders: ["Cookie", null, 42, { token: HIDDEN }] });
        });

        test("a list under any other field is not read as names and values", () => {
            const masked = maskerWith({ named: ["password", "cookie"] }).maskRecord(written({
                missingFields: ["password", "email"],
                headers: ["Cookie", "sid=abc123"],
            }));

            expect(masked).toEqual({ missingFields: ["password", "email"], headers: ["Cookie", "sid=abc123"] });
        });

        test("a rawHeaders that is not a list is masked as the value it is", () => {
            const masked = maskerWith({ named: ["cookie"] }).maskRecord(written({ rawHeaders: { Cookie: "sid=abc123", Host: "a" } }));

            expect(masked).toEqual({ rawHeaders: { Cookie: HIDDEN, Host: "a" } });
        });
    });

    describe("a Map", () => {
        test("the value of an entry whose key is a secret name is replaced", () => {
            const masked = maskerWith({ named: ["set-cookie"] }).maskRecord(written({
                headers: new Map<string, string>([["set-cookie", "sid=abc123"], ["content-type", "text/html"]]),
            }));

            expect(masked).toEqual({
                headers: { "@class": "Map", entries: [["set-cookie", HIDDEN], ["content-type", "text/html"]] },
            });
        });

        test("an entry's value is masked at depth when its key is not secret", () => {
            const masked = maskerWith({ named: ["token"] }).maskRecord(written({
                sessions: new Map<string, unknown>([["ada", { token: "tok_1", device: "phone" }]]),
            }));

            expect(masked).toEqual({
                sessions: { "@class": "Map", entries: [["ada", { token: HIDDEN, device: "phone" }]] },
            });
        });

        test("a key that is no text is never a secret name", () => {
            const masked = maskerWith({ named: ["token"] }).maskRecord(written({
                byId: new Map<unknown, string>([[1, "one"], [{ token: "tok_1" }, "kept"]]),
            }));

            expect(masked).toEqual({
                byId: { "@class": "Map", entries: [[1, "one"], [{ "token": HIDDEN }, "kept"]] },
            });
        });

        test("an object with an entries list that is not a written Map is not read as a Map", () => {
            const masked = maskerWith({ named: ["token"] }).maskRecord(written({ page: { entries: [["token", "kept"]] } }));

            expect(masked).toEqual({ page: { entries: [["token", "kept"]] } });
        });
    });

    describe("the secrets inside strings", () => {
        test("are replaced in every string, at any depth, when the rules say so", () => {
            const masked = maskerWith({ named: ["token"], text: true }).maskRecord(written({
                callback: "https://shop.example/hook?token=abc123",
                steps: ["connected", "sent Bearer eyJhbGciOi.payload.sig"],
                upstream: { dsn: "postgres://app:p4ss@db/shop" },
            }));

            expect(masked).toEqual({
                callback: `https://shop.example/hook?token=${HIDDEN}`,
                steps: ["connected", `sent Bearer ${HIDDEN}`],
                upstream: { dsn: `postgres://app:${HIDDEN}@db/shop` },
            });
        });

        test("are left as they are when the rules turn that off, while secret-named fields are still replaced", () => {
            const masked = maskerWith({ named: ["token"], text: false }).maskRecord(written({
                callback: "https://shop.example/hook?token=abc123",
                token: "tok_1",
            }));

            expect(masked).toEqual({ callback: "https://shop.example/hook?token=abc123", token: HIDDEN });
        });

        test("a field's name is never rewritten, even when it reads like a secret in text", () => {
            const masked = maskerWith({ named: ["token"], text: true }).maskRecord(written({ "?token=abc123": "kept" }));

            expect(Object.keys(masked)).toEqual(["?token=abc123"]);
        });

        test("maskText() replaces the secrets in a message, and hands back the same text when the rules turn that off", () => {
            const message = "login failed: password=hunter2";

            expect(maskerWith({ containing: ["password"], text: true }).maskText(message)).toBe(`login failed: password=${HIDDEN}`);
            expect(maskerWith({ containing: ["password"], text: false }).maskText(message)).toBe(message);
        });
    });

    describe("an error", () => {
        function writtenError(error: unknown): SerialisedException
        {
            return LogValueNormaliser.normaliseThrown(error);
        }

        test("has its message, its log details and its stack frames masked, and its name kept", () => {
            const error = new PaymentRefusedError("401 from https://api:s3cret@pay.example/v1");
            const masked = maskerWith({ named: ["authorization"], text: true }).maskRecord(written({ error: error }));
            const maskedError = masked["error"] as SerialisedException;

            expect(maskedError.name).toBe("PaymentRefusedError");
            expect(maskedError.message).toBe(`401 from https://api:${HIDDEN}@pay.example/v1`);
            expect(maskedError.properties).toEqual({ headers: { Authorization: HIDDEN, Accept: "application/json" }, attempt: 3 });
            expect(maskedError.stack.length).toBeGreaterThan(0);
            expect(maskedError.stack.join("\n")).not.toContain("s3cret");
        });

        test("a secret written inside a stack frame is replaced", () => {
            const serialised = LogValueNormaliser.markAsSerialisedException({
                name: "Error",
                message: "boom",
                stack: ["fetch (https://api:s3cret@pay.example/v1/client.js:10:5)", "handle (/app/Handler.ts:3:1)"],
            });
            const masked = maskerWith({ text: true }).maskRecord({ error: serialised });

            expect((masked["error"] as SerialisedException).stack).toEqual([
                `fetch (https://api:${HIDDEN}@pay.example/v1/client.js:10:5)`,
                "handle (/app/Handler.ts:3:1)",
            ]);
        });

        test("its cause chain and an AggregateError's errors are masked the same way", () => {
            const root = new PaymentRefusedError("root: token=abc123 was refused");
            const outer = new Error("outer failed", { cause: new Error("middle: Bearer abc.def.ghi", { cause: root }) });
            const gathered = new AggregateError([new Error("first: password=hunter2"), root], "several failed");
            const masker = maskerWith({ named: ["token", "authorization"], containing: ["password"], text: true });

            const maskedOuter = masker.maskRecord({ error: writtenError(outer) })["error"] as SerialisedException;
            const maskedGathered = masker.maskRecord({ error: writtenError(gathered) })["error"] as SerialisedException;

            expect(maskedOuter.cause?.message).toBe(`middle: Bearer ${HIDDEN}`);
            expect(maskedOuter.cause?.cause?.message).toBe(`root: token=${HIDDEN} was refused`);
            expect(maskedOuter.cause?.cause?.properties).toEqual({
                headers: { Authorization: HIDDEN, Accept: "application/json" },
                attempt: 3,
            });
            expect(maskedGathered.errors?.map((error) => error.message)).toEqual([
                `first: password=${HIDDEN}`,
                `root: token=${HIDDEN} was refused`,
            ]);
        });

        test("the keys an error is written under are never judged as field names", () => {
            // Every structural key is named as a secret field here: a masker
            // that walked an error like a plain object would hide the lot.
            const masker = maskerWith({ named: ["name", "message", "stack", "cause", "errors", "properties"] });
            const error = new AggregateError([new Error("inner")], "outer", { cause: new Error("why") });
            const maskedError = masker.maskRecord(written({ error: Object.assign(error, { code: "E1" }) }))["error"] as SerialisedException;

            expect(maskedError.name).toBe("AggregateError");
            expect(maskedError.message).toBe("outer");
            expect(maskedError.properties).toEqual({ code: "E1" });
            expect(maskedError.cause?.message).toBe("why");
            expect(maskedError.errors?.map((gathered) => gathered.message)).toEqual(["inner"]);
            expect(maskedError.stack).toBeInstanceOf(Array);
        });

        test("a plain object that only looks like an error is judged by its keys, as any object is", () => {
            const lookalike = { name: "Error", message: "boom", stack: ["a", "b"] };
            const masked = maskerWith({ named: ["message"] }).maskRecord(written({ report: lookalike }));

            expect(masked).toEqual({ report: { name: "Error", message: HIDDEN, stack: ["a", "b"] } });
        });

        test("the masked copy is still recognised as an error, and so is each error inside it", () => {
            const error = new AggregateError([new Error("inner")], "outer", { cause: new Error("why") });
            const maskedError = maskerWith({ named: ["token"] }).maskRecord(written({ error: error }))["error"] as SerialisedException;

            expect(LogValueNormaliser.isSerialisedException(maskedError)).toBe(true);
            expect(LogValueNormaliser.isSerialisedException(maskedError.cause)).toBe(true);
            expect(LogValueNormaliser.isSerialisedException(maskedError.errors?.[0])).toBe(true);
        });

        test("an error with no log details, no cause and no gathered errors gains none of those keys", () => {
            const maskedError = maskerWith({ named: ["token"] }).maskRecord(written({ error: new Error("plain") }))["error"] as SerialisedException;

            expect(Object.keys(maskedError).sort()).toEqual(["message", "name", "stack"]);
        });

        test("an error nested inside an object or a list is masked too", () => {
            const error = new PaymentRefusedError("refused");
            const masked = maskerWith({ named: ["authorization"] }).maskRecord(written({ failures: [{ cause: error }] }));
            const nested = ((masked["failures"] as readonly NormalisedLogRecord[])[0] as NormalisedLogRecord)["cause"] as SerialisedException;

            expect(nested.properties).toEqual({ headers: { Authorization: HIDDEN, Accept: "application/json" }, attempt: 3 });
        });

        test("an error under a secret-named field is replaced whole", () => {
            expect(maskerWith({ named: ["secret"] }).maskRecord(written({ secret: new Error("boom") }))).toEqual({ secret: HIDDEN });
        });
    });

    describe("the values handed in", () => {
        test("are never changed: a record frozen at every depth is masked without a throw, and reads as it did", () => {
            const original = deepFrozen(written({
                token: "tok_1",
                card: { token: "tok_2", last4: "4242" },
                rawHeaders: ["Cookie", "sid=abc123"],
                note: "password=hunter2",
                error: new PaymentRefusedError("https://api:s3cret@pay.example"),
            }));
            const snapshot = JSON.stringify(original);

            const masked = maskerWith({ named: ["token", "cookie", "authorization"], containing: ["password"], text: true }).maskRecord(original);

            expect(JSON.stringify(original)).toBe(snapshot);
            expect(JSON.stringify(masked)).not.toContain("tok_1");
        });

        test("a record with nothing to hide comes back equal, as a copy", () => {
            const original = written({ userId: 42, tags: ["a", "b"], nested: { ok: true } });
            const masked = maskerWith({ named: ["token"], text: true }).maskRecord(original);

            expect(masked).toEqual(original);
            expect(masked).not.toBe(original);
        });

        test("an empty record comes back empty", () => {
            expect(maskerWith({ named: ["token"] }).maskRecord({})).toEqual({});
        });

        test("every kind of written value that holds no secret passes through as it is", () => {
            const original = written({
                text: "plain",
                whole: 42,
                fraction: 0.1 + 0.2,
                negativeZero: -0,
                notANumber: Number.NaN,
                big: 2n ** 64n,
                yes: true,
                nothing: null,
                missing: undefined,
                when: new Date(0),
                emoji: "🙂",
                list: [1, [2, [3]]],
            });

            expect(maskerWith({ named: ["token"], text: true }).maskRecord(original)).toEqual(original);
        });
    });

    describe("the rules a new app starts with", () => {
        const masker = LogSecretMasker.withDefaultRules();

        test.each([...LogSecretMasker.DEFAULT_NAMED_FIELDS])("hide a field named '%s'", (fieldName: string) => {
            expect(masker.maskRecord({ [fieldName]: "s3cret" })).toEqual({ [fieldName]: HIDDEN });
        });

        test.each([
            ["apiKey"],
            ["API_KEY"],
            ["Authorization"],
            ["Set-Cookie"],
            ["accessToken"],
            ["refreshToken"],
            ["clientSecret"],
            ["X-Api-Key"],
            ["password"],
            ["newPassword"],
            ["password_confirmation"],
            ["currentPassword"],
        ])("hide '%s', another spelling of a default name or a name containing 'password'", (fieldName) => {
            expect(masker.maskRecord({ [fieldName]: "s3cret" })).toEqual({ [fieldName]: HIDDEN });
        });

        test.each([
            ["tokenCount"],
            ["resetToken"],
            ["secretary"],
            ["cookies"],
            ["author"],
            ["key"],
            ["email"],
            ["passwd"],
        ])("leave '%s' as it is: the named list matches whole names only", (fieldName) => {
            expect(masker.maskRecord({ [fieldName]: "kept" })).toEqual({ [fieldName]: "kept" });
        });

        test("replace the secrets inside text", () => {
            expect(LogSecretMasker.DEFAULT_MASKS_SECRETS_IN_TEXT).toBe(true);
            expect(masker.maskText("Bearer eyJhbGciOi.payload.sig")).toBe(`Bearer ${HIDDEN}`);
        });

        test("are the lists the framework declares, with 'password' the one contained word", () => {
            expect(LogSecretMasker.DEFAULT_NAMED_FIELDS).toEqual([
                "token",
                "secret",
                "authorization",
                "proxy-authorization",
                "cookie",
                "set-cookie",
                "api_key",
                "x-api-key",
                "access_token",
                "refresh_token",
                "client_secret",
            ]);
            expect(LogSecretMasker.DEFAULT_FIELDS_CONTAINING).toEqual(["password"]);
        });
    });

    describe("rules that name no field", () => {
        test("hide no field by its name, and still replace the secrets inside text", () => {
            const masked = maskerWith({ text: true }).maskRecord(written({
                token: "tok_1",
                password: "hunter2",
                upstream: "https://api:s3cret@pay.example",
            }));

            expect(masked).toEqual({ token: "tok_1", password: "hunter2", upstream: `https://api:${HIDDEN}@pay.example` });
        });
    });

    describe("rules that cannot be read", () => {
        test("a named list holding an entry that names no field is refused as the masker is built", () => {
            const refusal = FailureCapture.thrown(() => maskerWith({ named: ["token", "_"] }), LoggerError);

            expect(refusal.message).toContain("logging.masking.fields.named");
        });

        test("a containing list holding an empty word is refused as the masker is built", () => {
            const refusal = FailureCapture.thrown(() => maskerWith({ containing: [""] }), LoggerError);

            expect(refusal.message).toContain("logging.masking.fields.containing");
        });
    });
});
