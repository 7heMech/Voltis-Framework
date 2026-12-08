import { describe, expect, test } from "bun:test";

import { SecretFieldNames } from "@voltis/modules/Logging/Masking/SecretFieldNames";
import { SecretTextMasker } from "@voltis/modules/Logging/Masking/SecretTextMasker";

/**
 * The secrets a log replaces inside a piece of text. A secret can sit in
 * a string where no field name says so (an address an error quotes, a raw
 * request kept as one string, a response body), so masking by field name
 * alone would let it through. This file pins each thing the text masker
 * replaces, what it deliberately leaves alone so ordinary sentences stay
 * readable, and that every pattern reads a long or hostile string in time
 * proportional to its length.
 */

const HIDDEN = SecretTextMasker.HIDDEN_VALUE;

/** A masker with the field names a new app starts with: a few exact names, and any name containing "password". */
function defaultMasker(): SecretTextMasker
{
    return new SecretTextMasker(new SecretFieldNames(["token", "secret", "api_key", "access_token"], ["password"]));
}

/** A masker whose lists name no field, so only the fixed patterns apply. */
function maskerNamingNoField(): SecretTextMasker
{
    return new SecretTextMasker(new SecretFieldNames([], []));
}

describe("SecretTextMasker", () => {
    test("a hidden value is written as [hidden]", () => {
        expect(HIDDEN).toBe("[hidden]");
    });

    describe("the password in an address", () => {
        test.each([
            ["an https address", "https://api:s3cret@pay.example/v1", `https://api:${HIDDEN}@pay.example/v1`],
            ["a connection string", "postgres://app:p4ss@db.internal:5432/shop", `postgres://app:${HIDDEN}@db.internal:5432/shop`],
            ["a password holding a colon", "redis://cache:a:b:c@10.0.0.1", `redis://cache:${HIDDEN}@10.0.0.1`],
            ["a password with a percent escape", "amqp://svc:p%40ss@mq", `amqp://svc:${HIDDEN}@mq`],
            ["an empty user name", "smtp://:p4ss@mail.example", `smtp://:${HIDDEN}@mail.example`],
        ])("is replaced in %s, and the rest of the address is kept", (_case, text, expected) => {
            expect(maskerNamingNoField().mask(text)).toBe(expected);
        });

        test("is replaced in each address of a sentence that holds several", () => {
            const text = "tried https://a:one@x.example then https://b:two@y.example and gave up";

            expect(maskerNamingNoField().mask(text)).toBe(
                `tried https://a:${HIDDEN}@x.example then https://b:${HIDDEN}@y.example and gave up`
            );
        });

        test.each([
            ["an address with a user and no password", "https://deploy@git.example/repo.git"],
            ["a host and a port", "http://localhost:8080/health"],
            ["a port, then an @ later in the path", "http://localhost:8080/users/@ada"],
            ["an IPv6 host and a port", "http://[::1]:8080/a@b"],
            ["an email address", "mailto:ada@example.com"],
            ["a colon and an @ with a space between", "see http://docs.example: note@section"],
        ])("%s is left as it is", (_case, text) => {
            expect(maskerNamingNoField().mask(text)).toBe(text);
        });
    });

    describe("a name=value pair with a secret name", () => {
        test.each([
            ["after ?", "GET /hook?token=abc123&page=2", `GET /hook?token=${HIDDEN}&page=2`],
            ["after &", "/hook?page=2&api_key=sk_live_1", `/hook?page=2&api_key=${HIDDEN}`],
            ["at the start of the text", "token=abc123&page=2", `token=${HIDDEN}&page=2`],
            ["after white space", "login failed password=hunter2 for ada", `login failed password=${HIDDEN} for ada`],
            ["after ;", "Server=db;Password=p4ss;Database=shop", `Server=db;Password=${HIDDEN};Database=shop`],
            ["before a fragment", "/cb?access_token=at_1#done", `/cb?access_token=${HIDDEN}#done`],
            ["in upper case", "?TOKEN=abc123", `?TOKEN=${HIDDEN}`],
            ["in camel case", "?apiKey=k1", `?apiKey=${HIDDEN}`],
        ])("has its value replaced %s", (_case, text, expected) => {
            expect(defaultMasker().mask(text)).toBe(expected);
        });

        test("a quoted value is replaced whole, spaces included", () => {
            expect(defaultMasker().mask(`password="correct horse battery" next`)).toBe(`password=${HIDDEN} next`);
            expect(defaultMasker().mask("password='correct horse' next")).toBe(`password=${HIDDEN} next`);
        });

        test("a name written with percent escapes is judged as the name it stands for, and kept as written", () => {
            expect(defaultMasker().mask("?%74oken=abc123")).toBe(`?%74oken=${HIDDEN}`);
        });

        test("a name whose escapes cannot be decoded is judged as it was written", () => {
            // `%zz` is no escape: the name is not `token`, and it still contains `password` below.
            expect(defaultMasker().mask("?%zztoken=abc123")).toBe("?%zztoken=abc123");
            expect(defaultMasker().mask("?%zzpassword=abc123")).toBe(`?%zzpassword=${HIDDEN}`);
        });

        test("a name in brackets is judged by its last part as well", () => {
            expect(defaultMasker().mask("?user[token]=abc&user[name]=ada")).toBe(`?user[token]=${HIDDEN}&user[name]=ada`);
            expect(defaultMasker().mask("?a[b][api_key]=k1")).toBe(`?a[b][api_key]=${HIDDEN}`);
        });

        test.each([
            ["a pair with another name", "?page=2&sort=token"],
            ["a secret name with an empty value", "?token=&page=2"],
            ["a secret name with no =", "the token was refused"],
            ["a name that only ends with an exact name", "?reset_token=abc123"],
            ["a name inside a longer word", "mytoken=abc123"],
        ])("%s is left as it is", (_case, text) => {
            expect(defaultMasker().mask(text)).toBe(text);
        });

        test("no pair is replaced when the lists name no field", () => {
            expect(maskerNamingNoField().mask("?token=abc123&password=hunter2")).toBe("?token=abc123&password=hunter2");
        });
    });

    describe("a JSON pair with a secret name", () => {
        test.each([
            ["a string value", `{"token":"abc123","page":2}`, `{"token":"${HIDDEN}","page":2}`],
            ["spaces around the colon", `{ "token" : "abc123" }`, `{ "token" : "${HIDDEN}" }`],
            ["an escaped quote in the value", `{"token":"a\\"b","x":1}`, `{"token":"${HIDDEN}","x":1}`],
            ["a number", `{"token": 12345, "x": 1}`, `{"token": "${HIDDEN}", "x": 1}`],
            ["true", `{"secret":true}`, `{"secret":"${HIDDEN}"}`],
            ["a nested object's pair", `{"auth":{"access_token":"at_1"}}`, `{"auth":{"access_token":"${HIDDEN}"}}`],
            ["a name containing a listed word", `{"newPassword":"hunter2"}`, `{"newPassword":"${HIDDEN}"}`],
        ])("has its value replaced: %s", (_case, text, expected) => {
            expect(defaultMasker().mask(text)).toBe(expected);
        });

        test("the masked text is still JSON, with every other pair as it was", () => {
            const body = JSON.stringify({ token: "abc123", user: { name: "Ada", password: "hunter2" }, pages: [1, 2] });

            expect(JSON.parse(defaultMasker().mask(body))).toEqual({
                token: HIDDEN,
                user: { name: "Ada", password: HIDDEN },
                pages: [1, 2],
            });
        });

        test("a null value stays null", () => {
            expect(defaultMasker().mask(`{"token":null}`)).toBe(`{"token":null}`);
        });

        test("a value that is an object or a list is left as it is, and the text stays as it was written", () => {
            expect(defaultMasker().mask(`{"token":{"kind":"bearer"}}`)).toBe(`{"token":{"kind":"bearer"}}`);
            expect(defaultMasker().mask(`{"token":["a","b"]}`)).toBe(`{"token":["a","b"]}`);
        });

        test("a pair inside a secret-named object is still judged by its own name", () => {
            expect(defaultMasker().mask(`{"token":{"secret":"s1","kind":"bearer"}}`)).toBe(
                `{"token":{"secret":"${HIDDEN}","kind":"bearer"}}`
            );
        });

        test.each([
            ["a pair with another name", `{"page":"token"}`],
            ["a quoted word that is no name", `the "token" was refused`],
            ["a secret word as a value", `{"kind":"password"}`],
        ])("%s is left as it is", (_case, text) => {
            expect(defaultMasker().mask(text)).toBe(text);
        });
    });

    describe("a credential header's line", () => {
        test.each([
            ["Authorization", "Authorization: Basic dXNlcjpwYXNz", `Authorization: ${HIDDEN}`],
            ["Proxy-Authorization", "Proxy-Authorization: Digest abc", `Proxy-Authorization: ${HIDDEN}`],
            ["Cookie", "Cookie: sid=abc123; theme=dark", `Cookie: ${HIDDEN}`],
            ["Set-Cookie", "Set-Cookie: sid=abc123; Path=/; HttpOnly", `Set-Cookie: ${HIDDEN}`],
            ["a name in lower case", "authorization: Bearer abc.def", `authorization: ${HIDDEN}`],
            ["no space after the colon", "Cookie:sid=abc123", `Cookie:${HIDDEN}`],
        ])("%s has everything after it on the line replaced", (_case, text, expected) => {
            expect(maskerNamingNoField().mask(text)).toBe(expected);
        });

        test("only the header's own line of a raw request is replaced", () => {
            const rawRequest = "GET /v1 HTTP/1.1\r\nHost: pay.example\r\nAuthorization: Basic dXNlcjpwYXNz\r\nAccept: */*\r\n";

            expect(maskerNamingNoField().mask(rawRequest)).toBe(
                `GET /v1 HTTP/1.1\r\nHost: pay.example\r\nAuthorization: ${HIDDEN}\r\nAccept: */*\r\n`
            );
        });

        test("the rest of the line is replaced wherever the header's name appears, a sentence included", () => {
            // The masker cannot tell a header's line from a sentence holding the
            // same word and a colon, and hides both: no secret is ever kept.
            expect(maskerNamingNoField().mask("Request sent with Cookie: sid=abc123")).toBe(`Request sent with Cookie: ${HIDDEN}`);
            expect(maskerNamingNoField().mask("Bad cookie: missing")).toBe(`Bad cookie: ${HIDDEN}`);
        });

        test.each([
            ["double quotes", `refused header "Cookie: sid=abc123"`, `refused header "Cookie: ${HIDDEN}`],
            ["single quotes", "refused header 'Authorization: Basic dXNlcjpwYXNz'", `refused header 'Authorization: ${HIDDEN}`],
            ["brackets", "headers were [Set-Cookie: sid=abc123]", `headers were [Set-Cookie: ${HIDDEN}`],
        ])("a header's line quoted in %s is replaced to the end of the line, the closing mark included", (_case, text, expected) => {
            expect(maskerNamingNoField().mask(text)).toBe(expected);
        });

        test.each([
            ["a longer header name ending with one", "X-Cookie: 1"],
            ["a longer word ending with one", "mycookie: 1"],
            ["the plural", "cookies: 3"],
            ["a header with nothing after the colon", "Cookie:"],
            ["a quoted JSON name, which the JSON rule owns", `{"cookie":{"kind":"session"}}`],
        ])("%s is left as it is", (_case, text) => {
            expect(maskerNamingNoField().mask(text)).toBe(text);
        });
    });

    describe("a Bearer or Basic credential", () => {
        test.each([
            ["a JSON web token", "sent Bearer eyJhbGciOi.eyJzdWIi.sig_1 to the API", `sent Bearer ${HIDDEN} to the API`],
            ["an encoded user and password", "used Basic dXNlcjpwYXNz", `used Basic ${HIDDEN}`],
            ["a scheme in lower case", "bearer abc123def456", `bearer ${HIDDEN}`],
            ["a short credential", "Bearer a1", `Bearer ${HIDDEN}`],
            ["letters in mixed case", "Bearer aBcDeFgH", `Bearer ${HIDDEN}`],
            ["more than twenty lower-case letters", `Bearer ${"a".repeat(21)}`, `Bearer ${HIDDEN}`],
            ["several spaces before it", "Bearer    abc123", `Bearer    ${HIDDEN}`],
        ])("is replaced: %s", (_case, text, expected) => {
            expect(maskerNamingNoField().mask(text)).toBe(expected);
        });

        test.each([
            ["Basic authentication failed"],
            ["Bearer token missing"],
            ["Bearer Authentication is required"],
            ["the bearer of bad news"],
            [`Bearer ${"a".repeat(20)}`],
            ["Basic"],
            ["a Bearer."],
        ])("an ordinary word after the scheme is left as it is: '%s'", (text) => {
            expect(maskerNamingNoField().mask(text)).toBe(text);
        });

        test("a scheme inside a longer word is not a scheme", () => {
            expect(maskerNamingNoField().mask("Forbearer abc123")).toBe("Forbearer abc123");
        });
    });

    describe("text as a whole", () => {
        test("text holding no secret is handed back as the very same string", () => {
            const text = "Order 42 was placed by customer 7 at 09:30, total 12.50";

            expect(defaultMasker().mask(text)).toBe(text);
        });

        test("an empty string stays empty", () => {
            expect(defaultMasker().mask("")).toBe("");
        });

        test("every kind of secret in one text is replaced", () => {
            const text = [
                "401 from https://api:s3cret@pay.example/v1?token=abc123",
                `body {"access_token":"at_1"}`,
                "Cookie: sid=abc123",
                "then Bearer eyJhbGciOi.payload.sig",
            ].join("\n");

            expect(defaultMasker().mask(text)).toBe([
                `401 from https://api:${HIDDEN}@pay.example/v1?token=${HIDDEN}`,
                `body {"access_token":"${HIDDEN}"}`,
                `Cookie: ${HIDDEN}`,
                `then Bearer ${HIDDEN}`,
            ].join("\n"));
        });

        test("masking text that is already masked changes nothing more", () => {
            const text = `https://api:s3cret@pay.example?token=abc {"secret":"s1"} Authorization: Basic eA== Bearer abc.def`;
            const maskedOnce = defaultMasker().mask(text);

            expect(defaultMasker().mask(maskedOnce)).toBe(maskedOnce);
        });

        test("text outside ASCII around a secret is kept exactly", () => {
            const text = "Zahlung für Zoë 🙂 abgelehnt: password=geheim — später erneut";

            expect(defaultMasker().mask(text)).toBe(`Zahlung für Zoë 🙂 abgelehnt: password=${HIDDEN} — später erneut`);
        });

        test("a secret value holding characters outside ASCII is replaced whole", () => {
            expect(defaultMasker().mask("?token=geheim🙂ñ&page=2")).toBe(`?token=${HIDDEN}&page=2`);
        });

        test("one masker gives the same answer however many times it is asked", () => {
            const masker = defaultMasker();
            const text = "?token=abc123 and Bearer abc.def.ghi";

            expect([masker.mask(text), masker.mask(text), masker.mask(text)]).toEqual([
                `?token=${HIDDEN} and Bearer ${HIDDEN}`,
                `?token=${HIDDEN} and Bearer ${HIDDEN}`,
                `?token=${HIDDEN} and Bearer ${HIDDEN}`,
            ]);
        });
    });

    describe("long and hostile text", () => {
        const LENGTH = 1_000_000;

        // Each string is built to make a careless pattern retry from every
        // position. A pattern that read it in quadratic time would take
        // minutes here; the limit is far above what one pass needs, so a
        // loaded machine does not fail it.
        test.each([
            ["one long word", "a".repeat(LENGTH)],
            ["a long run after ://", `://${"a".repeat(LENGTH)}`],
            ["a user and a long password with no @", `://u:${"b".repeat(LENGTH)}`],
            ["many colon-separated parts after ://", `://a${":b".repeat(LENGTH / 2)}`],
            ["many ://", "://".repeat(LENGTH / 3)],
            ["many quotes", "\"".repeat(LENGTH)],
            ["a quote and a long name with no closing quote", `"${"n".repeat(LENGTH)}`],
            ["many quoted words", "\"a\"".repeat(LENGTH / 3)],
            ["many = signs", "=".repeat(LENGTH)],
            ["many ? and names with no =", "?a".repeat(LENGTH / 2)],
            ["a long name before one =", `?${"n".repeat(LENGTH)}=v`],
            ["many colons", ":".repeat(LENGTH)],
            ["many header names with no colon", "cookie ".repeat(LENGTH / 7)],
            ["many schemes with no credential", "Bearer ".repeat(LENGTH / 7)],
            ["a scheme and one long credential", `Bearer ${"x1".repeat(LENGTH / 2)}`],
            ["many backslashes inside a quoted name", `"${"\\\\".repeat(LENGTH / 2)}`],
        ])("%s is read in one pass", (_case, text) => {
            const startedAt = performance.now();

            defaultMasker().mask(text);

            expect(performance.now() - startedAt).toBeLessThan(5_000);
        }, 20_000);

        test("a secret at the end of a long text is still replaced", () => {
            const text = `${"lorem ipsum ".repeat(50_000)}password=hunter2`;
            const masked = defaultMasker().mask(text);

            expect(masked.endsWith(`password=${HIDDEN}`)).toBe(true);
            expect(masked).not.toContain("hunter2");
        });
    });
});
