import { describe, expect, test } from "bun:test";
import { CookieError } from "#voltis/modules/Http/Cookies/Errors/CookieError";
import { CookieTooLargeError } from "#voltis/modules/Http/Cookies/Errors/CookieTooLargeError";
import { InvalidCookieAttributesError } from "#voltis/modules/Http/Cookies/Errors/InvalidCookieAttributesError";
import { InvalidCookieNameError } from "#voltis/modules/Http/Cookies/Errors/InvalidCookieNameError";
import { InvalidCookiePrefixError } from "#voltis/modules/Http/Cookies/Errors/InvalidCookiePrefixError";

/**
 * Unit tests for the cookie error family.
 *
 * These errors are the typed failure vocabulary the cookie subsystem throws
 * when a cookie cannot be built, validated, or serialised. The suite pins the
 * contract every subclass must honour:
 *
 *   - it is both a `CookieError` and a plain `Error` (prototype-chain dispatch);
 *   - a `static displayName` matching the class name survives minification;
 *   - a stable machine-readable `.code`;
 *   - `this.name` is set so stack traces read sensibly;
 *   - the message carries the diagnostic fields the caller needs;
 *   - `{ cause }` is forwarded to the underlying `Error`.
 *
 * A single `catch (CookieError)` must catch every subclass — the suite proves
 * that too.
 */
describe("Cookie error family", () =>
{
    describe("CookieTooLargeError", () =>
    {
        test("is both a CookieError and an Error so catch-all dispatch matches it", () =>
        {
            const error = new CookieTooLargeError("session", 5000, 4096);

            expect(error).toBeInstanceOf(CookieTooLargeError);
            expect(error).toBeInstanceOf(CookieError);
            expect(error).toBeInstanceOf(Error);
        });

        test("exposes a static displayName matching the class name for minification safety", () =>
        {
            // The minifier collapses `.name`, so framework diagnostics read the
            // stable `displayName` literal instead. If a refactor renames the
            // class but forgets displayName, this canary fires.
            expect(CookieTooLargeError.displayName).toBe("CookieTooLargeError");
        });

        test("carries the stable 'cookie-too-large' code", () =>
        {
            expect(new CookieTooLargeError("session", 5000, 4096).code).toBe("cookie-too-large");
        });

        test("sets this.name to the class name so stack traces are readable", () =>
        {
            const error = new CookieTooLargeError("session", 5000, 4096);

            expect(error.name).toBe("CookieTooLargeError");
            expect(String(error.stack)).toStartWith("CookieTooLargeError");
        });

        test("retains the cookie name, byte length, and max bytes as typed fields", () =>
        {
            const error = new CookieTooLargeError("session", 5000, 4096);

            expect(error.cookieName).toBe("session");
            expect(error.byteLength).toBe(5000);
            expect(error.maxBytes).toBe(4096);
        });

        test("the message names the cookie, the actual byte length, and the limit", () =>
        {
            // Pin every field the message must surface — a regression that drops
            // any one of them ships a less actionable diagnostic, not a different
            // class, so instanceof alone would not catch it.
            const error = new CookieTooLargeError("session", 5000, 4096);

            expect(error.message).toContain("'session'");
            expect(error.message).toContain("5000 bytes");
            expect(error.message).toContain("4096-byte limit");
        });

        test("the message uses the 'serialises to … exceeding the …-byte limit' phrasing unique to the too-large path", () =>
        {
            // A subclass-unique phrase, not just the cookie name: this pins that a
            // too-large diagnostic is recognisably distinct from an attributes,
            // name, or prefix diagnostic when all four pass through one logger.
            const error = new CookieTooLargeError("session", 5000, 4096);

            expect(error.message).toContain("serialises to");
            expect(error.message).toContain("-byte limit");
        });

        test("forwards { cause } to the underlying Error for failure chaining", () =>
        {
            const rootCause = new Error("encryption envelope overflow");

            const error = new CookieTooLargeError("session", 5000, 4096, { cause: rootCause });

            expect(error.cause).toBe(rootCause);
        });

        test("leaves cause undefined when no options are supplied", () =>
        {
            expect(new CookieTooLargeError("session", 5000, 4096).cause).toBeUndefined();
        });

        test("preserves a zero byte length and a zero limit verbatim rather than dropping them", () =>
        {
            // 0 is falsy; a naive `byteLength || fallback` would silently lose it.
            const error = new CookieTooLargeError("c", 0, 0);

            expect(error.byteLength).toBe(0);
            expect(error.maxBytes).toBe(0);
            expect(error.message).toContain("0 bytes");
        });

        test("renders a fractional byte length exactly as supplied", () =>
        {
            // Byte counts should be integers, but the class must not silently
            // floor or round a value it is handed — it reports what it is told.
            const error = new CookieTooLargeError("c", 4096.5, 4096);

            expect(error.byteLength).toBe(4096.5);
            expect(error.message).toContain("4096.5");
        });

        test("renders NaN and Infinity byte lengths without throwing or coercing to a different number", () =>
        {
            const notANumber = new CookieTooLargeError("c", Number.NaN, 4096);
            const infinite = new CookieTooLargeError("c", Number.POSITIVE_INFINITY, 4096);

            expect(notANumber.byteLength).toBeNaN();
            expect(notANumber.message).toContain("NaN");
            expect(infinite.byteLength).toBe(Number.POSITIVE_INFINITY);
            expect(infinite.message).toContain("Infinity");
        });

        test("embeds an emoji cookie name with surrogate pairs intact in the message", () =>
        {
            // "🍪".length === 2 — the class must template the name as-is rather
            // than mangling the surrogate pair.
            const error = new CookieTooLargeError("🍪", 5000, 4096);

            expect(error.cookieName).toBe("🍪");
            expect(error.message).toContain("'🍪'");
        });

        test("preserves a negative byte length verbatim rather than treating the field as unsigned", () =>
        {
            // The class looks signed-agnostic — it must report exactly what it is
            // handed, never silently abs() or clamp a nonsensical negative.
            const error = new CookieTooLargeError("c", -10, 4096);

            expect(error.byteLength).toBe(-10);
            expect(error.message).toContain("-10 bytes");
        });

        test("retains a negative-zero byte length as -0 without normalising it to +0", () =>
        {
            // Object.is distinguishes -0 from 0; a field that round-trips through
            // arithmetic could lose the sign. The class stores the value directly,
            // so -0 must survive.
            const error = new CookieTooLargeError("c", -0, 4096);

            expect(Object.is(error.byteLength, -0)).toBe(true);
        });

        test("renders a very large byte length without scientific-notation surprises", () =>
        {
            // A 50 MB payload is implausible but must not overflow or reformat the
            // figure — the template stringifies it as a plain integer.
            const fiftyMegabytes = 52_428_800;
            const error = new CookieTooLargeError("blob", fiftyMegabytes, 4096);

            expect(error.byteLength).toBe(fiftyMegabytes);
            expect(error.message).toContain("52428800 bytes");
        });
    });

    describe("InvalidCookieAttributesError", () =>
    {
        test("is both a CookieError and an Error so catch-all dispatch matches it", () =>
        {
            const error = new InvalidCookieAttributesError("session", "SameSite=None requires Secure");

            expect(error).toBeInstanceOf(InvalidCookieAttributesError);
            expect(error).toBeInstanceOf(CookieError);
            expect(error).toBeInstanceOf(Error);
        });

        test("exposes a static displayName matching the class name for minification safety", () =>
        {
            expect(InvalidCookieAttributesError.displayName).toBe("InvalidCookieAttributesError");
        });

        test("carries the stable 'invalid-cookie-attributes' code", () =>
        {
            expect(new InvalidCookieAttributesError("session", "reason").code).toBe("invalid-cookie-attributes");
        });

        test("sets this.name to the class name so stack traces are readable", () =>
        {
            const error = new InvalidCookieAttributesError("session", "reason");

            expect(error.name).toBe("InvalidCookieAttributesError");
            expect(String(error.stack)).toStartWith("InvalidCookieAttributesError");
        });

        test("retains the cookie name as a typed field", () =>
        {
            expect(new InvalidCookieAttributesError("session", "reason").cookieName).toBe("session");
        });

        test("the message names both the cookie and the reason it is invalid, under the attributes-specific prefix", () =>
        {
            // Pin the "Invalid attributes for cookie" prefix, not just the name —
            // it is the phrase that distinguishes this diagnostic from the name,
            // prefix, and too-large messages when they share one log sink.
            const error = new InvalidCookieAttributesError("session", "SameSite=None requires Secure");

            expect(error.message).toContain("Invalid attributes for cookie 'session'");
            expect(error.message).toContain("SameSite=None requires Secure");
        });

        test("forwards { cause } to the underlying Error for failure chaining", () =>
        {
            const rootCause = new Error("policy merge produced an inconsistent attribute set");

            const error = new InvalidCookieAttributesError("session", "reason", { cause: rootCause });

            expect(error.cause).toBe(rootCause);
        });

        test("leaves cause undefined when no options are supplied", () =>
        {
            expect(new InvalidCookieAttributesError("session", "reason").cause).toBeUndefined();
        });

        test("embeds an empty reason without throwing", () =>
        {
            // An empty reason is a degenerate input, but the class must template
            // it cleanly rather than crashing while building the message.
            const error = new InvalidCookieAttributesError("session", "");

            expect(error.message).toContain("'session'");
            expect(error.message).toEndWith(": ");
        });
    });

    describe("InvalidCookieNameError", () =>
    {
        test("is both a CookieError and an Error so catch-all dispatch matches it", () =>
        {
            const error = new InvalidCookieNameError("bad name");

            expect(error).toBeInstanceOf(InvalidCookieNameError);
            expect(error).toBeInstanceOf(CookieError);
            expect(error).toBeInstanceOf(Error);
        });

        test("exposes a static displayName matching the class name for minification safety", () =>
        {
            expect(InvalidCookieNameError.displayName).toBe("InvalidCookieNameError");
        });

        test("carries the stable 'invalid-cookie-name' code", () =>
        {
            expect(new InvalidCookieNameError("bad name").code).toBe("invalid-cookie-name");
        });

        test("sets this.name to the class name so stack traces are readable", () =>
        {
            const error = new InvalidCookieNameError("bad name");

            expect(error.name).toBe("InvalidCookieNameError");
            expect(String(error.stack)).toStartWith("InvalidCookieNameError");
        });

        test("retains the offending cookie name as a typed field", () =>
        {
            expect(new InvalidCookieNameError("bad name").cookieName).toBe("bad name");
        });

        test("the message quotes the offending name and explains the RFC 6265 token rule", () =>
        {
            const error = new InvalidCookieNameError("bad name");

            expect(error.message).toContain("Invalid cookie name 'bad name'");
            expect(error.message).toContain("RFC 6265 token");
        });

        test("forwards { cause } to the underlying Error for failure chaining", () =>
        {
            const rootCause = new Error("name failed the token regex");

            const error = new InvalidCookieNameError("bad name", { cause: rootCause });

            expect(error.cause).toBe(rootCause);
        });

        test("leaves cause undefined when no options are supplied", () =>
        {
            expect(new InvalidCookieNameError("bad name").cause).toBeUndefined();
        });

        test("quotes an empty offending name so the diagnostic still reads sensibly", () =>
        {
            // An empty name is the most common reason this fires; the message must
            // still render the (empty) quoted name rather than an undefined gap.
            const error = new InvalidCookieNameError("");

            expect(error.cookieName).toBe("");
            expect(error.message).toContain("''");
        });

        test("templates a name made of RFC 6265 separator characters verbatim rather than escaping or stripping them", () =>
        {
            // This error exists precisely because such names are illegal tokens,
            // so the offending characters MUST reach the field and the message
            // intact — a quote, semicolon, and equals that the class might be
            // tempted to sanitise are exactly what the developer needs to see.
            const offendingName = 'a=b;c"d';
            const error = new InvalidCookieNameError(offendingName);

            expect(error.cookieName).toBe(offendingName);
            expect(error.message).toContain(`'${offendingName}'`);
        });

        test("does not let a '__proto__' offending name pollute the instance or vanish from the field", () =>
        {
            // "__proto__" is a legitimate offending cookie name to report. The
            // class must store it as a plain string field, never interpret it as a
            // prototype assignment, and still template it into the message.
            const error = new InvalidCookieNameError("__proto__");

            expect(error.cookieName).toBe("__proto__");
            expect(Object.getPrototypeOf(error)).toBe(InvalidCookieNameError.prototype);
            expect(error.message).toContain("'__proto__'");
        });

        test("preserves a 'constructor' offending name as data, leaving the real constructor untouched", () =>
        {
            const error = new InvalidCookieNameError("constructor");

            expect(error.cookieName).toBe("constructor");
            expect(error.constructor).toBe(InvalidCookieNameError);
        });

        test("retains a combining-mark name without normalising its Unicode form", () =>
        {
            // "café" written as e + U+0301 (combining acute) must not be folded to
            // the precomposed "é" form — the class reports the bytes it was given.
            const decomposed = "café";
            const error = new InvalidCookieNameError(decomposed);

            expect(error.cookieName).toBe(decomposed);
            expect(error.cookieName.normalize("NFC")).not.toBe(decomposed);
        });

        test("renders a very long offending name in full rather than truncating the diagnostic", () =>
        {
            const longName = "x".repeat(10_000);
            const error = new InvalidCookieNameError(longName);

            expect(error.cookieName).toBe(longName);
            expect(error.message).toContain(longName);
        });
    });

    describe("InvalidCookiePrefixError", () =>
    {
        test("is both a CookieError and an Error so catch-all dispatch matches it", () =>
        {
            const error = new InvalidCookiePrefixError("__Host-sid", "__Host- requires Path=/");

            expect(error).toBeInstanceOf(InvalidCookiePrefixError);
            expect(error).toBeInstanceOf(CookieError);
            expect(error).toBeInstanceOf(Error);
        });

        test("exposes a static displayName matching the class name for minification safety", () =>
        {
            expect(InvalidCookiePrefixError.displayName).toBe("InvalidCookiePrefixError");
        });

        test("carries the stable 'invalid-cookie-prefix' code", () =>
        {
            expect(new InvalidCookiePrefixError("__Host-sid", "reason").code).toBe("invalid-cookie-prefix");
        });

        test("sets this.name to the class name so stack traces are readable", () =>
        {
            const error = new InvalidCookiePrefixError("__Host-sid", "reason");

            expect(error.name).toBe("InvalidCookiePrefixError");
            expect(String(error.stack)).toStartWith("InvalidCookiePrefixError");
        });

        test("retains the cookie name as a typed field", () =>
        {
            expect(new InvalidCookiePrefixError("__Host-sid", "reason").cookieName).toBe("__Host-sid");
        });

        test("the message names the prefixed cookie and the constraint it violated, under the prefix-specific phrasing", () =>
        {
            // Pin "violates its name-prefix contract" — the phrase unique to this
            // subclass — so this message cannot be confused with the attributes,
            // name, or too-large diagnostics at a shared log sink.
            const error = new InvalidCookiePrefixError("__Host-sid", "__Host- requires Path=/ and forbids Domain");

            expect(error.message).toContain("Cookie '__Host-sid' violates its name-prefix contract");
            expect(error.message).toContain("__Host- requires Path=/ and forbids Domain");
        });

        test("forwards { cause } to the underlying Error for failure chaining", () =>
        {
            const rootCause = new Error("prefix constraint check failed");

            const error = new InvalidCookiePrefixError("__Secure-token", "__Secure- requires Secure", { cause: rootCause });

            expect(error.cause).toBe(rootCause);
        });

        test("leaves cause undefined when no options are supplied", () =>
        {
            expect(new InvalidCookiePrefixError("__Host-sid", "reason").cause).toBeUndefined();
        });

        test("embeds an empty reason without throwing, leaving a trailing colon-space", () =>
        {
            // Degenerate input parity with the attributes error: an empty reason
            // must template cleanly rather than crashing while building the message.
            const error = new InvalidCookiePrefixError("__Host-sid", "");

            expect(error.message).toContain("'__Host-sid'");
            expect(error.message).toEndWith(": ");
        });
    });

    describe("prototype-chain dispatch across the whole family", () =>
    {
        const everySubclass: ReadonlyArray<{ readonly label: string; readonly error: CookieError }> = [
            { label: "CookieTooLargeError", error: new CookieTooLargeError("c", 5000, 4096) },
            { label: "InvalidCookieAttributesError", error: new InvalidCookieAttributesError("c", "reason") },
            { label: "InvalidCookieNameError", error: new InvalidCookieNameError("c") },
            { label: "InvalidCookiePrefixError", error: new InvalidCookiePrefixError("c", "reason") },
        ];

        test("a single instanceof CookieError check matches every subclass", () =>
        {
            // This is the contract userland relies on for
            // { exceptions: [CookieError], handler: ... } catch-all registration.
            for (const { label, error } of everySubclass)
            {
                expect(error).toBeInstanceOf(CookieError);
                expect(error.code, `${label} must declare a non-empty code`).not.toBe("");
            }
        });

        test("every subclass reports a distinct code so callers can branch on it", () =>
        {
            const codes = everySubclass.map(({ error }) => error.code);
            const uniqueCodes = new Set(codes);

            expect(uniqueCodes.size).toBe(everySubclass.length);
        });

        test("a thrown subclass is caught by a catch block typed against CookieError", () =>
        {
            // The black-box proof of the prototype-chain contract: throw the most
            // specific subclass and confirm the base-class catch claims it.
            let caught: unknown;

            try
            {
                throw new CookieTooLargeError("session", 5000, 4096);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(CookieError);
            expect(caught).toBeInstanceOf(CookieTooLargeError);
        });

        test("every subclass sets this.name to its own class name, overriding the base CookieError name", () =>
        {
            // The base constructor sets this.name = "CookieError"; each subclass
            // must overwrite it afterwards. A subclass that forgets to would report
            // the base name in stack traces — this pins the override per subclass.
            const expectedNames: ReadonlyArray<{ readonly error: CookieError; readonly name: string }> = [
                { error: new CookieTooLargeError("c", 1, 2), name: "CookieTooLargeError" },
                { error: new InvalidCookieAttributesError("c", "r"), name: "InvalidCookieAttributesError" },
                { error: new InvalidCookieNameError("c"), name: "InvalidCookieNameError" },
                { error: new InvalidCookiePrefixError("c", "r"), name: "InvalidCookiePrefixError" },
            ];

            for (const { error, name } of expectedNames)
            {
                expect(error.name).toBe(name);
                expect(error.name).not.toBe("CookieError");
            }
        });

        test("each subclass emits a recognisably distinct message opening so a shared logger can tell them apart", () =>
        {
            // Beyond the machine-readable .code, the human-readable message of each
            // subclass must begin with its own phrasing. If two subclasses ever
            // converged on the same opening, a developer reading the log could not
            // tell which failure mode fired without inspecting .code.
            const openings = [
                new CookieTooLargeError("c", 5000, 4096).message,
                new InvalidCookieAttributesError("c", "r").message,
                new InvalidCookieNameError("c").message,
                new InvalidCookiePrefixError("c", "r").message,
            ].map((message) => message.slice(0, 30));

            expect(new Set(openings).size).toBe(4);
        });
    });
});
