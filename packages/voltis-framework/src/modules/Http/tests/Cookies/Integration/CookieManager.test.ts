import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { CookieTooLargeError } from "@voltis/modules/Http/Cookies/Errors/CookieTooLargeError";
import { InvalidCookieAttributesError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookieAttributesError";
import { InvalidCookiePrefixError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookiePrefixError";
import { Context } from "@voltis/modules/Http/Context";
import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import {
    CapturingTransport,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Integration suite for `CookieManager` — the framework component that owns
 * cookie encryption / signing policy and the outbound `Set-Cookie` flush.
 *
 * The manager's policy is private, so every behaviour is exercised through its
 * three public seams:
 *   - `flush(context)` drains the response's queued cookies, protects each
 *     value per policy, validates attributes, enforces the size budget, and
 *     appends one `Set-Cookie` header per cookie.
 *   - `resolve(name, raw)` decrypts an inbound encrypted value (AAD-bound to the
 *     cookie name).
 *   - `resolveSigned(name, raw)` verifies an inbound signed value.
 *
 * Crypto reaches the manager through the GLOBAL Lockbox facade, so `beforeEach`
 * binds a real `EncryptionManager` (the same wiring a booted app produces) and
 * `afterEach` resets the global slot for isolation. The HKDF purpose the manager
 * isolates cookie keys under is `voltis.http.cookie` — encrypting / signing a
 * value here under that purpose with the cookie NAME as AAD reproduces exactly
 * what the manager does internally, which is how the round-trip cases are built.
 */
const COOKIE_PURPOSE = "voltis.http.cookie";

function requestContext(): Context
{
    return testContext(new Request("https://voltis.test/resource"));
}

/**
 * The single `Set-Cookie` value flushed for `cookieName`, or `undefined` when
 * no header was emitted for it. `getSetCookie()` returns every appended header
 * separately (never comma-joined), so this finds the one whose `name=` prefix
 * matches.
 */
function setCookieHeaderFor(context: Context, cookieName: string): string | undefined
{
    return context.response.headers.getSetCookie().find((header) => header.startsWith(`${cookieName}=`));
}

/** The raw wire value of a flushed cookie — everything between `name=` and the first `;`. */
function wireValueFor(context: Context, cookieName: string): string | undefined
{
    const header = setCookieHeaderFor(context, cookieName);

    if (header === undefined)
    {
        return undefined;
    }

    const valueWithAttributes = header.slice(`${cookieName}=`.length);
    const semicolonIndex = valueWithAttributes.indexOf(";");

    return semicolonIndex === -1 ? valueWithAttributes : valueWithAttributes.slice(0, semicolonIndex);
}

/**
 * Whether the capturing transport recorded a protection-downgrade warning for
 * `cookieName`. The warning is emitted on the HTTP channel and names both the
 * cookie and the "writing it plain" phrase shared by every downgrade path
 * (no-crypto fallback and excepted-name override alike).
 */
function degradeWarningWasLogged(transport: CapturingTransport, cookieName: string): boolean
{
    return transport.records().some((record) =>
        record.channel === "HTTP"
        && record.message.includes(`Cookie '${cookieName}'`)
        && record.message.includes("writing it plain"));
}

/**
 * Whether the downgrade warning recorded for `cookieName` came from the
 * **excepted-name** path specifically (not the no-crypto fallback). Pins the
 * exact branch via the "exception list" phrase only that path emits, so a test
 * cannot pass on the wrong downgrade reason.
 */
function exceptDowngradeWarningWasLogged(transport: CapturingTransport, cookieName: string): boolean
{
    return transport.records().some((record) =>
        record.channel === "HTTP"
        && record.message.includes(`Cookie '${cookieName}'`)
        && record.message.includes("writing it plain")
        && record.message.includes("exception list"));
}

/**
 * Whether the downgrade warning recorded for `cookieName` came from the
 * **global `encrypt: false`** path specifically (not the no-crypto fallback or
 * the except list). Pinned by the "encryption is disabled" phrase only that
 * path emits, so a test cannot pass on the wrong downgrade reason.
 */
function encryptDisabledDowngradeWarningWasLogged(transport: CapturingTransport, cookieName: string): boolean
{
    return transport.records().some((record) =>
        record.channel === "HTTP"
        && record.message.includes(`Cookie '${cookieName}'`)
        && record.message.includes("writing it plain")
        && record.message.includes("encryption is disabled"));
}

/**
 * Whether the capturing transport recorded the oversize-budget warning for
 * `cookieName` — the message unique to the `onOversize: "warn"` path, naming
 * the cookie and the browser-drop consequence.
 */
function oversizeWarningWasLogged(transport: CapturingTransport, cookieName: string): boolean
{
    return transport.records().some((record) =>
        record.channel === "HTTP"
        && record.message.includes(`Cookie '${cookieName}'`)
        && record.message.includes("budget"));
}

/**
 * Whether a blanket-default-suppressed warning was recorded for a `__Host-`
 * `cookieName` — the message unique to the path where a configured
 * `defaults.domain` / non-`/` `defaults.path` is dropped because the prefix
 * forbids it. Pinned by the "configured cookie default" phrase only that path
 * emits.
 */
function hostPrefixDefaultDropWarningWasLogged(transport: CapturingTransport, cookieName: string): boolean
{
    return transport.records().some((record) =>
        record.channel === "HTTP"
        && record.message.includes(`Cookie '${cookieName}'`)
        && record.message.includes("the configured cookie default"));
}

describe("CookieManager (integration — policy via flush / resolve / resolveSigned)", () =>
{
    beforeEach(() =>
    {
        Lockbox.bind(makeEncryptionManager());
    });

    afterEach(() =>
    {
        resetGlobalEncryptionManager();
    });

    describe("fromConfig defaults — the secure-by-default posture when no cookies block is supplied", () =>
    {
        test("an Auto cookie is encrypted: the wire value is a Lockbox token, never the plaintext", async () =>
        {
            // No `http.cookies` block at all → encrypt-by-default. The queued
            // plaintext must NOT appear on the wire; what ships is the base64url
            // Lockbox envelope, which `resolve` can recover.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie("session", "super-secret-value");

            await manager.flush(context);

            const wireValue = wireValueFor(context, "session");
            expect(wireValue).toBeDefined();
            expect(wireValue).not.toBe("super-secret-value");
            // The recovered value proves it was genuinely encrypted under the
            // cookie purpose + name AAD, not merely mangled.
            expect(await manager.resolve("session", wireValue!)).toBe("super-secret-value");
        });

        test("an Auto cookie carries the secure-by-default attributes HttpOnly, SameSite=Lax, and Path=/", async () =>
        {
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie("session", "value");

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toContain("HttpOnly");
            expect(header).toContain("SameSite=Lax");
            expect(header).toContain("Path=/");
        });

        test("secure:\"auto\" adds Secure when isProduction is true", async () =>
        {
            // `secure: "auto"` (the default) collapses to the app environment, so
            // a production boot marks every cookie Secure.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie("session", "value");

            await manager.flush(context);

            expect(setCookieHeaderFor(context, "session")).toContain("Secure");
        });

        test("secure:\"auto\" omits Secure when isProduction is false", async () =>
        {
            // The same default in development must NOT mark Secure — otherwise a
            // localhost (http) cookie would be silently dropped by the browser.
            const manager = CookieManager.fromConfig(undefined, false);
            const context = requestContext();
            context.response.cookie("session", "value");

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toBeDefined();
            expect(header).not.toContain("Secure");
        });

        test("secure:true (pinned, not \"auto\") adds Secure even in a non-production boot", async () =>
        {
            // The explicit-boolean branch of secure resolution is distinct from
            // "auto": a pinned `true` must mark Secure regardless of environment,
            // so isProduction=false here must NOT suppress it.
            const manager = CookieManager.fromConfig({ defaults: { secure: true } }, false);
            const context = requestContext();
            context.response.cookie("session", "value");

            await manager.flush(context);

            expect(setCookieHeaderFor(context, "session")).toContain("Secure");
        });

        test("a name in the `except` list is written plain — the raw value is visible on the wire", async () =>
        {
            // The canonical case is a CSRF token a frontend reads from
            // document.cookie. Even under encrypt-by-default, an excepted name
            // bypasses encryption so the value is readable verbatim.
            const manager = CookieManager.fromConfig({ except: ["XSRF-TOKEN"] }, true);
            const context = requestContext();
            context.response.cookie("XSRF-TOKEN", "csrf-abc123");

            await manager.flush(context);

            expect(wireValueFor(context, "XSRF-TOKEN")).toBe("csrf-abc123");
        });
    });

    describe("explicit protection modes — the per-cookie builder overrides Auto policy", () =>
    {
        test(".plain() writes the raw value even when encrypt-by-default is on", async () =>
        {
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie(Cookie.create("theme", "dark").plain());

            await manager.flush(context);

            expect(wireValueFor(context, "theme")).toBe("dark");
        });

        test(".signed() writes a readable vs1 token whose value `resolveSigned` recovers", async () =>
        {
            // A signed cookie stays readable (recoverable by anyone) but carries a
            // MAC. The framework signed-token format is `vs1.<kid>.<value>...`, so
            // the base64url of the original value is embedded in the token.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie(Cookie.create("flag", "locale=en-GB").signed());

            await manager.flush(context);

            const wireValue = wireValueFor(context, "flag");
            expect(wireValue).toBeDefined();
            expect(wireValue!.startsWith("vs1.")).toBe(true);
            expect(wireValue).not.toBe("locale=en-GB");
            // The value is still recoverable — signing preserves it, unlike encryption.
            expect(wireValue).toContain(Buffer.from("locale=en-GB", "utf8").toString("base64url"));
            expect(await manager.resolveSigned("flag", wireValue!)).toBe("locale=en-GB");
        });

        test("an explicit .encrypted() on an excepted name is downgraded to plain + WARN — the except list wins", async () =>
        {
            // Regression for a write/read asymmetry. The except list governs the
            // INBOUND leg unconditionally — resolve() sees only the name and
            // returns excepted names verbatim — so encrypting an excepted name on
            // write would ship ciphertext that request.cookie() hands back unread.
            // The except list is authoritative: an explicit .encrypted() on an
            // excepted name is ignored, the value is written plain, and a warning
            // names the conflict. Write and read then agree.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.fromConfig({ except: ["XSRF-TOKEN"] }, true);
                const context = requestContext();
                context.response.cookie(Cookie.create("XSRF-TOKEN", "csrf-abc123").encrypted());

                await manager.flush(context);
                await flushTestLogger();

                // The wire value is the raw plaintext, NOT a Lockbox token.
                const wireValue = wireValueFor(context, "XSRF-TOKEN");
                expect(wireValue).toBe("csrf-abc123");
                // The warning came from the excepted-name path specifically — not
                // the no-crypto fallback, which shares the "writing it plain" tail.
                expect(exceptDowngradeWarningWasLogged(transport, "XSRF-TOKEN")).toBe(true);

                // Symmetry restored: the inbound leg returns the same plaintext.
                expect(await manager.resolve("XSRF-TOKEN", wireValue!)).toBe("csrf-abc123");
            }
            finally
            {
                restore();
            }
        });

        test("an explicit .signed() on an excepted name is also downgraded to plain + WARN", async () =>
        {
            // Same authority for signing. A signed value changes the wire form to
            // a vs1 token, which the unified read (request.cookie) returns raw for
            // an excepted name — and a frontend reading document.cookie would see
            // the token, not the bare value. The except list wins: written plain.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.fromConfig({ except: ["XSRF-TOKEN"] }, true);
                const context = requestContext();
                context.response.cookie(Cookie.create("XSRF-TOKEN", "csrf-abc123").signed());

                await manager.flush(context);
                await flushTestLogger();

                const wireValue = wireValueFor(context, "XSRF-TOKEN");
                expect(wireValue).toBe("csrf-abc123");
                expect(wireValue!.startsWith("vs1.")).toBe(false);
                expect(exceptDowngradeWarningWasLogged(transport, "XSRF-TOKEN")).toBe(true);
            }
            finally
            {
                restore();
            }
        });

        test("an explicit .plain() on an excepted name is written plain WITHOUT a warning — no conflict to flag", async () =>
        {
            // .plain() agrees with the except list, so there is nothing to
            // downgrade and no warning fires. Distinguishes "downgraded a
            // conflicting mode" from "plain by request".
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.fromConfig({ except: ["XSRF-TOKEN"] }, true);
                const context = requestContext();
                context.response.cookie(Cookie.create("XSRF-TOKEN", "csrf-abc123").plain());

                await manager.flush(context);
                await flushTestLogger();

                expect(wireValueFor(context, "XSRF-TOKEN")).toBe("csrf-abc123");
                expect(degradeWarningWasLogged(transport, "XSRF-TOKEN")).toBe(false);
            }
            finally
            {
                restore();
            }
        });

        test("an explicit .encrypted() on a NON-excepted name is honoured — the downgrade is scoped to excepted names only", async () =>
        {
            // Boundary guard: the except-list downgrade must not over-reach. A name
            // NOT on the except list still encrypts when .encrypted() is requested,
            // round-tripping under the cookie purpose + name AAD. If this regressed
            // to plain, encryption-by-builder would be broken for every cookie.
            const manager = CookieManager.fromConfig({ except: ["XSRF-TOKEN"] }, true);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "secret-value").encrypted());

            await manager.flush(context);

            const wireValue = wireValueFor(context, "session");
            expect(wireValue).toBeDefined();
            expect(wireValue).not.toBe("secret-value");
            expect(await Lockbox.forPurpose(COOKIE_PURPOSE).decrypt(wireValue!, { aad: "session" }))
                .toBe("secret-value");
        });

        test("with encrypt:false, an Auto cookie is written plain", async () =>
        {
            // `encrypt: false` flips the default protection for Auto cookies to
            // plain across the board — the opt-out for an app that does its own
            // value protection.
            const manager = CookieManager.fromConfig({ encrypt: false }, true);
            const context = requestContext();
            context.response.cookie("session", "value");

            await manager.flush(context);

            expect(wireValueFor(context, "session")).toBe("value");
        });

        test("with encrypt:false, an explicit .encrypted() on a non-excepted name is downgraded to plain + WARN — and reads return the same plaintext", async () =>
        {
            // Regression for a write/read asymmetry. `encrypt: false` makes the
            // inbound read treat EVERY name as plaintext (resolve returns it raw),
            // so honouring an explicit .encrypted() would ship ciphertext that
            // request.cookie() hands back unread — the same mismatch the except
            // list guards against. `encrypt: false` is treated identically: the
            // explicit mode is dropped, the value written plain, and warned.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.fromConfig({ encrypt: false }, true);
                const context = requestContext();
                context.response.cookie(Cookie.create("session", "value").encrypted());

                await manager.flush(context);
                await flushTestLogger();

                // Written plain — the raw value, NOT a Lockbox token.
                const wireValue = wireValueFor(context, "session");
                expect(wireValue).toBe("value");
                expect(encryptDisabledDowngradeWarningWasLogged(transport, "session")).toBe(true);

                // Symmetry pinned through the READ path (resolve), not a direct
                // Lockbox.decrypt: what was written is what reads back.
                expect(await manager.resolve("session", wireValue!)).toBe("value");
            }
            finally
            {
                restore();
            }
        });

        test("with encrypt:false, an explicit .signed() on a non-excepted name is also downgraded to plain + WARN", async () =>
        {
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.fromConfig({ encrypt: false }, true);
                const context = requestContext();
                context.response.cookie(Cookie.create("flag", "en-GB").signed());

                await manager.flush(context);
                await flushTestLogger();

                const wireValue = wireValueFor(context, "flag");
                expect(wireValue).toBe("en-GB");
                expect(wireValue!.startsWith("vs1.")).toBe(false);
                expect(encryptDisabledDowngradeWarningWasLogged(transport, "flag")).toBe(true);
            }
            finally
            {
                restore();
            }
        });
    });

    describe("attribute validation at flush — each rejection pinned to its specific cause", () =>
    {
        // Every conflict here is between an attribute the cookie carries and the
        // resolved `secure` value. The manager pins `secure: false` via config so
        // the absence of Secure is the trigger, and each test asserts BOTH the
        // specific error class AND a path-unique message phrase — a bare "it
        // threw" could not tell the SameSite check from the Partitioned check
        // from the prefix checks.
        function insecureManager(): CookieManager
        {
            return CookieManager.fromConfig({ defaults: { secure: false } }, false);
        }

        test("SameSite=None without Secure throws InvalidCookieAttributesError naming the SameSite/None rule", async () =>
        {
            const manager = insecureManager();
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").sameSite(CookieSameSite.None));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidCookieAttributesError);
            expect((thrown as InvalidCookieAttributesError).message).toContain("SameSite=None requires Secure");
        });

        test("Partitioned without Secure throws InvalidCookieAttributesError naming the CHIPS rule", async () =>
        {
            // Pins the Partitioned branch specifically — it is a DIFFERENT
            // InvalidCookieAttributesError path from SameSite=None, distinguished
            // by the CHIPS phrase only this branch emits.
            const manager = insecureManager();
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").partitioned());

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidCookieAttributesError);
            expect((thrown as InvalidCookieAttributesError).message).toContain("Partitioned (CHIPS) cookies require Secure");
        });

        test("a __Secure- prefixed cookie without Secure throws InvalidCookiePrefixError naming the prefix rule", async () =>
        {
            const manager = insecureManager();
            const context = requestContext();
            context.response.cookie(Cookie.create("__Secure-session", "value"));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidCookiePrefixError);
            expect((thrown as InvalidCookiePrefixError).message).toContain("the __Secure- prefix requires Secure");
        });

        test("a __Host- prefixed cookie without Secure throws InvalidCookiePrefixError naming the Secure requirement", async () =>
        {
            // The __Host- prefix has three constraints; this case pins the FIRST
            // (Secure) by leaving Secure off while Path defaults to "/" and no
            // Domain is set, so only the Secure check can fire.
            const manager = insecureManager();
            const context = requestContext();
            context.response.cookie(Cookie.create("__Host-session", "value"));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidCookiePrefixError);
            expect((thrown as InvalidCookiePrefixError).message).toContain("the __Host- prefix requires Secure");
        });

        test("a __Host- prefixed cookie with Secure but Path!==\"/\" throws InvalidCookiePrefixError naming the Path rule", async () =>
        {
            // Secure is satisfied (set explicitly) so the Secure check passes and
            // the Path check is the one that fires — pinned by the "Path=/" phrase
            // that only that branch emits.
            const manager = insecureManager();
            const context = requestContext();
            context.response.cookie(Cookie.create("__Host-session", "value").secure().path("/admin"));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidCookiePrefixError);
            expect((thrown as InvalidCookiePrefixError).message).toContain("the __Host- prefix requires Path=/");
        });

        test("a __Host- prefixed cookie with Secure and Path=\"/\" but a Domain throws InvalidCookiePrefixError naming the Domain rule", async () =>
        {
            // Secure and Path=/ both satisfied, so the third constraint (no Domain)
            // is the one under test — pinned by the "forbids a Domain" phrase.
            const manager = insecureManager();
            const context = requestContext();
            context.response.cookie(Cookie.create("__Host-session", "value").secure().domain("example.com"));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidCookiePrefixError);
            expect((thrown as InvalidCookiePrefixError).message).toContain("the __Host- prefix forbids a Domain attribute");
        });

        test("a valid __Host- cookie (Secure, Path=\"/\", no Domain) flushes a single Set-Cookie header", async () =>
        {
            // The all-constraints-satisfied happy path: every __Host- rule is met,
            // so flush succeeds and emits exactly one header carrying Secure and
            // Path=/.
            const manager = insecureManager();
            const context = requestContext();
            context.response.cookie(Cookie.create("__Host-session", "value").secure());

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "__Host-session");
            expect(header).toBeDefined();
            expect(header).toContain("Secure");
            expect(header).toContain("Path=/");
            expect(context.response.headers.getSetCookie()).toHaveLength(1);
        });

        test("expiring a __Host- cookie in a non-production boot flushes a valid deletion instead of 500ing (regression)", async () =>
        {
            // Regression: with secure:"auto" resolving to false in a non-production
            // boot, expireCookie("__Host-…") resolved secure=false and tripped the
            // __Host- prefix-Secure check at flush — an InvalidCookiePrefixError
            // surfacing as a 500. expireCookie now forces the prefix-required
            // attributes, so the deletion both passes the outbound check AND is the
            // browser-compliant form (a prefix-violating deletion is ignored by the
            // browser, so forcing them is what makes the delete actually happen).
            const manager = CookieManager.fromConfig(undefined, false);
            const context = requestContext();
            context.response.expireCookie("__Host-session");

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "__Host-session");
            expect(header).toBeDefined();
            expect(header).toContain("Secure");
            expect(header).toContain("Path=/");
            expect(header).toContain("Max-Age=0");
            expect(header).not.toContain("Domain=");
        });

        test("expiring a __Secure- cookie in a non-production boot flushes a valid deletion instead of 500ing (regression)", async () =>
        {
            // Same regression for the __Secure- prefix, which requires only Secure.
            const manager = CookieManager.fromConfig(undefined, false);
            const context = requestContext();
            context.response.expireCookie("__Secure-session");

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "__Secure-session");
            expect(header).toBeDefined();
            expect(header).toContain("Secure");
            expect(header).toContain("Max-Age=0");
        });

        test("a per-cookie .secure(false) overrides a Secure-by-default production policy and trips the __Secure- prefix rule", async () =>
        {
            // The validator runs against the RESOLVED attributes, where a
            // per-cookie call wins over the policy default. A production manager
            // would otherwise mark this Secure, so this pins that the explicit
            // .secure(false) is what the prefix check sees — and that it is the
            // __Secure- prefix branch (not SameSite/None) that fires.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie(Cookie.create("__Secure-session", "value").secure(false));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidCookiePrefixError);
            expect((thrown as InvalidCookiePrefixError).message).toContain("the __Secure- prefix requires Secure");
        });
    });

    describe("__Host- prefix overrides blanket domain/path defaults", () =>
    {
        test("a __Host- cookie does NOT inherit defaults.domain — it flushes valid with a warning, instead of 500ing (regression)", async () =>
        {
            // Regression: resolveAttributes merged defaults.domain into every
            // cookie, so a configured default domain (a normal subdomain-sharing
            // choice) was inherited by every __Host- cookie that set none of its
            // own — which the __Host- prefix forbids — tripping the validator and
            // 500ing at flush. The prefix constraint now wins: the blanket default
            // is dropped (with a warn) so the __Host- cookie flushes with no Domain.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.fromConfig({ defaults: { domain: "example.com", secure: true } }, true);
                const context = requestContext();
                context.response.cookie(Cookie.create("__Host-session", "value").secure());

                await manager.flush(context);
                await flushTestLogger();

                const header = setCookieHeaderFor(context, "__Host-session");
                expect(header).toBeDefined();
                expect(header).toContain("Secure");
                expect(header).toContain("Path=/");
                // The configured default domain was dropped — never reaches the wire.
                expect(header).not.toContain("Domain=");
                expect(hostPrefixDefaultDropWarningWasLogged(transport, "__Host-session")).toBe(true);
            }
            finally
            {
                restore();
            }
        });

        test("a __Host- cookie does NOT inherit a non-\"/\" defaults.path — it is forced to Path=/ (the latent twin of the domain bug)", async () =>
        {
            // defaults.path has the same exposure as defaults.domain, latent only
            // because it usually equals "/". A non-"/" default would otherwise
            // break the __Host- Path=/ rule; it is dropped to "/" with the warn.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.fromConfig({ defaults: { path: "/app", secure: true } }, true);
                const context = requestContext();
                context.response.cookie(Cookie.create("__Host-session", "value").secure());

                await manager.flush(context);
                await flushTestLogger();

                const header = setCookieHeaderFor(context, "__Host-session");
                expect(header).toBeDefined();
                expect(header).toContain("Path=/");
                expect(header).not.toContain("/app");
                expect(hostPrefixDefaultDropWarningWasLogged(transport, "__Host-session")).toBe(true);
            }
            finally
            {
                restore();
            }
        });

        test("an explicit .domain() on a __Host- cookie still throws even when defaults.domain is set — the default-drop never masks a deliberate contradiction", async () =>
        {
            // The default-drop is scoped to the INHERITED default. An explicit
            // per-cookie domain is a deliberate contradiction of the prefix and
            // stays a loud failure — the validator rejects it exactly as before.
            const manager = CookieManager.fromConfig({ defaults: { domain: "example.com", secure: true } }, true);
            const context = requestContext();
            context.response.cookie(Cookie.create("__Host-session", "value").secure().domain("evil.example"));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(InvalidCookiePrefixError);
            expect((thrown as InvalidCookiePrefixError).message).toContain("the __Host- prefix forbids a Domain attribute");
        });

        test("a __Secure- cookie STILL inherits defaults.domain — the default-drop is scoped to __Host- only", async () =>
        {
            // Boundary guard: only __Host- forbids a Domain. __Secure- permits one,
            // so the blanket default must still apply to it. If this regressed, the
            // fix would have over-reached and stripped a legitimate default.
            const manager = CookieManager.fromConfig({ defaults: { domain: "example.com", secure: true } }, true);
            const context = requestContext();
            context.response.cookie(Cookie.create("__Secure-session", "value").secure());

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "__Secure-session");
            expect(header).toBeDefined();
            expect(header).toContain("Domain=example.com");
            expect(header).toContain("Secure");
        });
    });

    describe("size budget — the per-cookie byte limit measured over the whole Set-Cookie value", () =>
    {
        // The serialised header for a plain "session=value" cookie under a
        // dev (non-secure) manager is exactly:
        //   `session=value; Path=/; HttpOnly; SameSite=Lax`  → 45 bytes.
        // This fixed length lets the boundary be pinned exactly rather than
        // approximately.
        const EXACT_HEADER_BYTES = 45;

        test("a cookie whose serialised header exceeds maxBytes with onOversize:\"throw\" throws CookieTooLargeError", async () =>
        {
            const manager = CookieManager.fromConfig(
                { encrypt: false, maxBytes: EXACT_HEADER_BYTES - 1, onOversize: "throw" },
                false
            );
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value"));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(CookieTooLargeError);
            // The error carries the offending name and the measured byte length,
            // distinguishing it from any other flush failure.
            expect((thrown as CookieTooLargeError).cookieName).toBe("session");
            expect((thrown as CookieTooLargeError).byteLength).toBe(EXACT_HEADER_BYTES);
            expect((thrown as CookieTooLargeError).maxBytes).toBe(EXACT_HEADER_BYTES - 1);
        });

        test("a cookie at exactly maxBytes passes (the budget is inclusive, <=)", async () =>
        {
            // The boundary value itself must NOT throw — the budget check is
            // `byteLength <= maxBytes`, so a header of exactly maxBytes is legal.
            const manager = CookieManager.fromConfig(
                { encrypt: false, maxBytes: EXACT_HEADER_BYTES, onOversize: "throw" },
                false
            );
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value"));

            await manager.flush(context);

            expect(setCookieHeaderFor(context, "session")).toBeDefined();
        });

        test("the budget is measured over the ENCRYPTED wire value, so encryption inflation can blow a plaintext-comfortable cookie", async () =>
        {
            // The whole reason CookieTooLargeError exists: AEAD encryption adds a
            // fixed envelope plus ~1.4× expansion, so a 200-byte plaintext value
            // serialises to far more once encrypted. The budget check runs AFTER
            // protectValue, so the measured byteLength reflects the inflated wire
            // form — the error's byteLength must exceed the plaintext length, not
            // merely the raw value size.
            const plaintextValue = "x".repeat(200);
            const manager = CookieManager.fromConfig({ maxBytes: 250, onOversize: "throw" }, true);
            const context = requestContext();
            context.response.cookie("session", plaintextValue);

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(CookieTooLargeError);
            expect((thrown as CookieTooLargeError).cookieName).toBe("session");
            // The inflation is the point: the measured length is well beyond the
            // plaintext value, proving the budget saw the encrypted envelope.
            expect((thrown as CookieTooLargeError).byteLength).toBeGreaterThan(plaintextValue.length);
            expect((thrown as CookieTooLargeError).maxBytes).toBe(250);
        });

        test("with onOversize:\"warn\" an over-budget cookie does not throw and the header is still emitted", async () =>
        {
            // "warn" emits a log line via the HTTP channel and ships the cookie
            // anyway, letting the browser decide. The logger must be bound for the
            // warn() call, so a capturing logger is installed for this case.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.fromConfig(
                    { encrypt: false, maxBytes: EXACT_HEADER_BYTES - 1, onOversize: "warn" },
                    false
                );
                const context = requestContext();
                context.response.cookie(Cookie.create("session", "value"));

                await manager.flush(context);
                // The warn() dispatch is asynchronous; drain it before asserting
                // the record landed on the capturing transport.
                await flushTestLogger();

                expect(setCookieHeaderFor(context, "session")).toBeDefined();
                expect(oversizeWarningWasLogged(transport, "session")).toBe(true);
            }
            finally
            {
                restore();
            }
        });
    });

    describe("two-pass flush — a failure on a later cookie leaves NO partial Set-Cookie headers", () =>
    {
        test("queuing [good, oversize-throwing] throws and writes zero Set-Cookie headers", async () =>
        {
            // The manager builds and validates every header BEFORE appending any,
            // so the throw on the oversize second cookie must not leave the first
            // cookie's header half-written on the response.
            const manager = CookieManager.fromConfig(
                { encrypt: false, maxBytes: 50, onOversize: "throw" },
                false
            );
            const context = requestContext();
            context.response.cookie(Cookie.create("good", "ok"));
            context.response.cookie(Cookie.create("oversized", "y".repeat(100)));

            let thrown: unknown = null;
            try { await manager.flush(context); }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(CookieTooLargeError);
            // The all-or-nothing guarantee: not even the good cookie reached the
            // response.
            expect(context.response.headers.has("Set-Cookie")).toBe(false);
            expect(context.response.headers.getSetCookie()).toHaveLength(0);
        });
    });

    describe("inbound resolve() — encrypted-value round-trip bound to the cookie name as AAD", () =>
    {
        test("a value encrypted under the cookie purpose + name AAD round-trips through resolve", async () =>
        {
            const manager = CookieManager.fromConfig(undefined, true);
            const token = await Lockbox.forPurpose(COOKIE_PURPOSE).encrypt("session-value", { aad: "session" });

            expect(await manager.resolve("session", token)).toBe("session-value");
        });

        test("resolving under a DIFFERENT name (AAD mismatch) returns undefined rather than the value", async () =>
        {
            // The cookie NAME is bound as AAD, so a token minted for "session"
            // cannot be replayed under "other" — the AAD mismatch fails
            // authentication and resolve reports the cookie absent (undefined),
            // never the recovered value.
            const manager = CookieManager.fromConfig(undefined, true);
            const token = await Lockbox.forPurpose(COOKIE_PURPOSE).encrypt("session-value", { aad: "session" });

            expect(await manager.resolve("other", token)).toBeUndefined();
        });

        test("a tampered ciphertext token returns undefined, never a throw", async () =>
        {
            // A failed decrypt is a normal inbound condition (an attacker-mangled
            // or stale cookie), so resolve absorbs it to undefined rather than
            // surfacing a TamperedPayloadError to the request path.
            const manager = CookieManager.fromConfig(undefined, true);
            const token = await Lockbox.forPurpose(COOKIE_PURPOSE).encrypt("session-value", { aad: "session" });
            const tampered = token.slice(0, -4) + "AAAA";

            expect(await manager.resolve("session", tampered)).toBeUndefined();
        });

        test("a structurally-garbage token returns undefined", async () =>
        {
            const manager = CookieManager.fromConfig(undefined, true);

            expect(await manager.resolve("session", "not-a-valid-token!@#$%")).toBeUndefined();
        });

        test("an excepted name returns the raw value verbatim — no decrypt attempted", async () =>
        {
            // An excepted name is plaintext on both legs: resolve returns whatever
            // raw value arrived, without trying (and failing) to decrypt it.
            const manager = CookieManager.fromConfig({ except: ["XSRF-TOKEN"] }, true);

            expect(await manager.resolve("XSRF-TOKEN", "csrf-raw-value")).toBe("csrf-raw-value");
        });

        test("with encrypt:false every name resolves as plaintext, so even a genuine Lockbox token comes back raw rather than decrypted", async () =>
        {
            // `encrypt: false` flips isPlaintextName() true for ALL names (a
            // different branch from the per-name except check). A value that IS a
            // valid encrypted token for this name must therefore be returned
            // verbatim — resolve() makes no decrypt attempt — distinguishing the
            // encrypt-disabled branch from the encrypt-on AAD-decrypt path that
            // would recover the plaintext.
            const manager = CookieManager.fromConfig({ encrypt: false }, true);
            const token = await Lockbox.forPurpose(COOKIE_PURPOSE).encrypt("session-value", { aad: "session" });

            const resolved = await manager.resolve("session", token);
            expect(resolved).toBe(token);
            expect(resolved).not.toBe("session-value");
        });

        test("an excepted-name resolve passes prototype-pollution-shaped values through untouched", async () =>
        {
            // A name like "__proto__" is just a string key here — the resolver
            // applies no per-name policy beyond the except check and must not
            // treat a dangerous-looking value specially.
            const manager = CookieManager.fromConfig({ except: ["__proto__"] }, true);

            expect(await manager.resolve("__proto__", "constructor")).toBe("constructor");
        });
    });

    describe("inbound resolveSigned() — signed-value round-trip bound to the cookie name as AAD", () =>
    {
        test("a value signed under the cookie purpose + name AAD round-trips through resolveSigned", async () =>
        {
            const manager = CookieManager.fromConfig(undefined, true);
            const token = Lockbox.forPurpose(COOKIE_PURPOSE).sign("locale=en-GB", { aad: "flag" });

            expect(await manager.resolveSigned("flag", token)).toBe("locale=en-GB");
        });

        test("verifying a signed token under a DIFFERENT name (AAD mismatch) returns undefined", async () =>
        {
            const manager = CookieManager.fromConfig(undefined, true);
            const token = Lockbox.forPurpose(COOKIE_PURPOSE).sign("locale=en-GB", { aad: "flag" });

            expect(await manager.resolveSigned("other", token)).toBeUndefined();
        });

        test("a structurally-valid signed token whose signature byte was flipped fails MAC verification and returns undefined", async () =>
        {
            // Distinct from the malformed case below: this token has the correct
            // `vs1.<kid>.<value>.<signature>` shape and parses cleanly — only the
            // signature segment is corrupted, so the rejection comes from the MAC
            // verify itself, not a structural parse failure. Pinning the verify
            // path means a regression that stopped checking the MAC (and trusted
            // any well-formed token) would flip this to a non-undefined result.
            const manager = CookieManager.fromConfig(undefined, true);
            const token = Lockbox.forPurpose(COOKIE_PURPOSE).sign("locale=en-GB", { aad: "flag" });
            const segments = token.split(".");
            const signatureSegment = segments[segments.length - 1]!;
            segments[segments.length - 1] = signatureSegment.slice(0, -2)
                + (signatureSegment.slice(-2) === "AA" ? "BB" : "AA");
            const tampered = segments.join(".");

            expect(await manager.resolveSigned("flag", tampered)).toBeUndefined();
        });

        test("a malformed signed token returns undefined rather than throwing", async () =>
        {
            const manager = CookieManager.fromConfig(undefined, true);

            expect(await manager.resolveSigned("flag", "vs1.deadbeef.tampered.signature")).toBeUndefined();
        });

        test("resolveSigned ignores the plaintext exception list — a signed token under an excepted name is still verified", async () =>
        {
            // Unlike resolve(), resolveSigned() is gated ONLY by cryptoEnabled,
            // never by `encrypt` or `except`. A signed cookie carries a MAC that
            // must be checked regardless of the name's plaintext policy, so an
            // excepted name does NOT short-circuit to the raw value here — the
            // token is genuinely verified and the original value recovered.
            const manager = CookieManager.fromConfig({ except: ["flag"] }, true);
            const token = Lockbox.forPurpose(COOKIE_PURPOSE).sign("locale=en-GB", { aad: "flag" });

            expect(await manager.resolveSigned("flag", token)).toBe("locale=en-GB");
        });
    });

    describe("plaintext() manager — the headless / no-crypto fallback", () =>
    {
        test("resolve returns the raw value unchanged for every name", async () =>
        {
            // The plaintext manager has cryptoEnabled=false, so every inbound
            // value is treated as plaintext regardless of name.
            const manager = CookieManager.plaintext();

            expect(await manager.resolve("session", "abc123")).toBe("abc123");
            expect(await manager.resolve("anything", "raw")).toBe("raw");
        });

        test("the empty string round-trips through resolve as the empty string, not undefined", async () =>
        {
            // An empty plaintext value is distinct from an absent cookie — the
            // null-crypto path must not collapse "" to undefined.
            const manager = CookieManager.plaintext();

            const resolved = await manager.resolve("flag", "");
            expect(resolved).toBe("");
            expect(resolved).not.toBeUndefined();
        });

        test("resolveSigned always returns undefined — a MAC cannot be verified without a key", async () =>
        {
            const manager = CookieManager.plaintext();

            expect(await manager.resolveSigned("session", "abc123")).toBeUndefined();
        });

        test("flush writes every cookie plain — the raw value appears on the wire", async () =>
        {
            const manager = CookieManager.plaintext();
            const context = requestContext();
            context.response.cookie("session", "raw-session-value");

            await manager.flush(context);

            expect(wireValueFor(context, "session")).toBe("raw-session-value");
        });

        test("an explicit .encrypted() cookie degrades to plain WITH a warning when no crypto is configured", async () =>
        {
            // The no-crypto fallback cannot honour an encrypted/signed request, so
            // it degrades to plain and logs a warning rather than failing the
            // response. The warning goes through the HTTP channel, so a capturing
            // logger is installed to both satisfy log() and assert the warning.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.plaintext();
                const context = requestContext();
                context.response.cookie(Cookie.create("session", "secret-value").encrypted());

                await manager.flush(context);
                await flushTestLogger();

                // Degraded to plain: the raw value, not a Lockbox token.
                expect(wireValueFor(context, "session")).toBe("secret-value");
                expect(degradeWarningWasLogged(transport, "session")).toBe(true);
            }
            finally
            {
                restore();
            }
        });

        test("an explicit .signed() cookie also degrades to plain with a warning", async () =>
        {
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.plaintext();
                const context = requestContext();
                context.response.cookie(Cookie.create("flag", "en-GB").signed());

                await manager.flush(context);
                await flushTestLogger();

                expect(wireValueFor(context, "flag")).toBe("en-GB");
                expect(degradeWarningWasLogged(transport, "flag")).toBe(true);
            }
            finally
            {
                restore();
            }
        });

        test("an explicit .plain() cookie is written plain WITHOUT a degrade warning", async () =>
        {
            // Plain is exactly what the no-crypto manager would do anyway, so no
            // capability was lost and no warning should fire. This pins that the
            // warning is specific to the encrypted/signed degrade, not emitted for
            // every cookie under the plaintext manager.
            const { transport, restore } = installCapturingLogger();
            try
            {
                const manager = CookieManager.plaintext();
                const context = requestContext();
                context.response.cookie(Cookie.create("theme", "dark").plain());

                await manager.flush(context);
                // Drain the logger so the absence of a warning is asserted after
                // any record would have landed — not merely before it dispatched.
                await flushTestLogger();

                expect(wireValueFor(context, "theme")).toBe("dark");
                expect(degradeWarningWasLogged(transport, "theme")).toBe(false);
            }
            finally
            {
                restore();
            }
        });
    });

    describe("fromConfig attribute defaults — a config default appears on the wire when the cookie sets no per-cookie value", () =>
    {
        // These cases pin the five `defaults.*` fields that map into
        // ResolvedCookieDefaults but are never exercised through flush by the
        // secure-by-default suite above (which covers only the `secure` field).
        // PLAIN cookies are used throughout so the assertions are about
        // attribute resolution alone — no encryption is involved. Each test
        // asserts the EXACT Set-Cookie substring the default produces, so a
        // regression that dropped a default would flip the substring check.

        test("defaults.domain is emitted as a Domain attribute on a cookie that sets no .domain()", async () =>
        {
            // A config-supplied default domain must reach the wire verbatim when
            // the cookie itself carries no domain — pinned by the exact
            // "Domain=example.com" spelling Bun emits.
            const manager = CookieManager.fromConfig({ defaults: { domain: "example.com" } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain());

            await manager.flush(context);

            expect(setCookieHeaderFor(context, "session")).toContain("Domain=example.com");
        });

        test("defaults.path overrides the \"/\" fallback and appears as Path=/app when the cookie sets no .path()", async () =>
        {
            // The path default is distinct from the implicit "/": a non-root
            // default must surface as exactly "Path=/app", not "Path=/".
            const manager = CookieManager.fromConfig({ defaults: { path: "/app" } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain());

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toContain("Path=/app");
            expect(header).not.toContain("Path=/;");
        });

        test("defaults.sameSite of Strict appears as SameSite=Strict on a cookie that sets no .sameSite()", async () =>
        {
            // The default SameSite policy must reach the wire — pinned to the
            // Strict spelling specifically, distinguishing it from the Lax floor
            // the no-block default would otherwise produce.
            const manager = CookieManager.fromConfig({ defaults: { sameSite: CookieSameSite.Strict } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain());

            await manager.flush(context);

            expect(setCookieHeaderFor(context, "session")).toContain("SameSite=Strict");
        });

        test("defaults.httpOnly false omits the HttpOnly attribute entirely", async () =>
        {
            // The false branch of the httpOnly default: a cookie that sets no
            // .httpOnly() must carry NO HttpOnly attribute when the policy
            // default is false. Absence — not a substring — is the assertion.
            const manager = CookieManager.fromConfig({ defaults: { httpOnly: false } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain());

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toBeDefined();
            expect(header).not.toContain("HttpOnly");
        });

        test("defaults.httpOnly true emits the HttpOnly attribute (the inverse of the false default)", async () =>
        {
            // The true branch, asserted alongside the false case so both
            // directions of the httpOnly default are pinned and a regression
            // that inverted the flag would break one or the other.
            const manager = CookieManager.fromConfig({ defaults: { httpOnly: true } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain());

            await manager.flush(context);

            expect(setCookieHeaderFor(context, "session")).toContain("HttpOnly");
        });

        test("defaults.partitioned true emits Partitioned when paired with a Secure default", async () =>
        {
            // Partitioned (CHIPS) requires Secure to pass validation, so the
            // default is paired with secure:true here. The default must surface
            // as the exact "Partitioned" token on a cookie that sets neither
            // attribute itself.
            const manager = CookieManager.fromConfig(
                { defaults: { partitioned: true, secure: true } },
                false
            );
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain());

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toContain("Partitioned");
            expect(header).toContain("Secure");
        });
    });

    describe("per-cookie attribute builders win over fromConfig defaults", () =>
    {
        // The mirror of the block above: when a cookie sets an attribute
        // explicitly, the per-cookie value must beat the config default. Each
        // case pins that the BUILDER value (not the default) is what reaches the
        // wire, asserting both the winning substring and the absence of the
        // overridden default's substring.

        test(".path(\"/override\") beats a defaults.path of \"/app\"", async () =>
        {
            const manager = CookieManager.fromConfig({ defaults: { path: "/app" } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain().path("/override"));

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toContain("Path=/override");
            expect(header).not.toContain("Path=/app");
        });

        test(".domain(\"cookie.example\") beats a defaults.domain of \"default.example\"", async () =>
        {
            const manager = CookieManager.fromConfig({ defaults: { domain: "default.example" } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain().domain("cookie.example"));

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toContain("Domain=cookie.example");
            expect(header).not.toContain("Domain=default.example");
        });

        test(".sameSite(Lax) beats a defaults.sameSite of Strict", async () =>
        {
            const manager = CookieManager.fromConfig({ defaults: { sameSite: CookieSameSite.Strict } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain().sameSite(CookieSameSite.Lax));

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toContain("SameSite=Lax");
            expect(header).not.toContain("SameSite=Strict");
        });

        test(".httpOnly(false) beats a defaults.httpOnly of true — the attribute is omitted", async () =>
        {
            // The per-cookie false must suppress the HttpOnly the policy default
            // (true) would otherwise add: absence proves the builder won.
            const manager = CookieManager.fromConfig({ defaults: { httpOnly: true } }, false);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain().httpOnly(false));

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toBeDefined();
            expect(header).not.toContain("HttpOnly");
        });

        test(".partitioned(false) beats a defaults.partitioned of true — the attribute is omitted", async () =>
        {
            // The default pairs partitioned:true with secure:true (so the default
            // alone would validate); the per-cookie .partitioned(false) must
            // suppress the Partitioned token while Secure (untouched) remains.
            const manager = CookieManager.fromConfig(
                { defaults: { partitioned: true, secure: true } },
                false
            );
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "value").plain().partitioned(false));

            await manager.flush(context);

            const header = setCookieHeaderFor(context, "session");
            expect(header).toBeDefined();
            expect(header).not.toContain("Partitioned");
            expect(header).toContain("Secure");
        });
    });

    describe("flush edge cases", () =>
    {
        test("an empty cookie queue flushes nothing — no Set-Cookie header is appended", async () =>
        {
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();

            await manager.flush(context);

            expect(context.response.headers.has("Set-Cookie")).toBe(false);
        });

        test("multiple queued cookies each produce their own separate Set-Cookie header", async () =>
        {
            // One Set-Cookie header per cookie — never comma-joined. Two distinct
            // names must yield two headers, each recoverable on its own.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie("session", "session-value");
            context.response.cookie(Cookie.create("theme", "dark").plain());

            await manager.flush(context);

            expect(context.response.headers.getSetCookie()).toHaveLength(2);
            expect(wireValueFor(context, "theme")).toBe("dark");
            expect(await manager.resolve("session", wireValueFor(context, "session")!)).toBe("session-value");
        });

        test("re-queuing the same cookie identity flushes a single header carrying the last-written value", async () =>
        {
            // The jar is last-write-wins by name + path + domain, so two queued
            // "session" cookies with the default scope collapse to one. The
            // manager drains the deduplicated queue: exactly one Set-Cookie, and
            // it carries the second value, never the first.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "first").plain());
            context.response.cookie(Cookie.create("session", "second").plain());

            await manager.flush(context);

            expect(context.response.headers.getSetCookie()).toHaveLength(1);
            expect(wireValueFor(context, "session")).toBe("second");
        });

        test("two cookies sharing a name but differing in path both flush as separate headers", async () =>
        {
            // A different path is a different identity, so both survive the jar
            // and the manager emits one header each — proving the per-cookie loop
            // does not collapse same-name cookies that are genuinely distinct.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie(Cookie.create("session", "root").plain());
            context.response.cookie(Cookie.create("session", "admin").plain().path("/admin"));

            await manager.flush(context);

            expect(context.response.headers.getSetCookie()).toHaveLength(2);
        });

        test("the empty string survives the encrypt → resolve round-trip as the empty string under a real manager", async () =>
        {
            // An empty VALUE (not an empty token) must encrypt and decrypt back to
            // "" — the crypto path must not collapse a legitimately-empty value to
            // undefined, which would be indistinguishable from an absent cookie.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            context.response.cookie("session", "");

            await manager.flush(context);

            const wireValue = wireValueFor(context, "session");
            expect(wireValue).toBeDefined();
            const resolved = await manager.resolve("session", wireValue!);
            expect(resolved).toBe("");
            expect(resolved).not.toBeUndefined();
        });

        test("a multibyte unicode value survives the encrypt → resolve round-trip byte-for-byte", async () =>
        {
            // "🙂".length === 2 (surrogate pair) and a combining accent is its own
            // code point; encryption must not normalise or truncate the value.
            const manager = CookieManager.fromConfig(undefined, true);
            const context = requestContext();
            const unicodeValue = "café́-🙂-naïve";
            context.response.cookie("session", unicodeValue);

            await manager.flush(context);

            const wireValue = wireValueFor(context, "session");
            expect(await manager.resolve("session", wireValue!)).toBe(unicodeValue);
        });
    });
});

describe("CookieManager — hostOnly() against a configured default domain", () =>
{
    // The session's cookie relies on this: a jar-wide `defaults.domain`
    // would otherwise send it to every subdomain of the site.
    const managerWithDefaultDomain = (): CookieManager => CookieManager.fromConfig({ defaults: { domain: "example.test" } }, false);

    test("a cookie that sets nothing takes the default domain, and one built with hostOnly() is sent with no Domain at all", async () =>
    {
        const manager = managerWithDefaultDomain();
        const context = requestContext();

        context.response.cookie(Cookie.create("theme", "dark").plain());
        context.response.cookie(Cookie.create("visit", "1").plain().hostOnly());
        await manager.flush(context);

        expect(setCookieHeaderFor(context, "theme")).toContain("Domain=example.test");
        expect(setCookieHeaderFor(context, "visit")).not.toContain("Domain=");
    });

    test("hostOnly() and domain() replace each other, so the one called last decides", async () =>
    {
        const manager = managerWithDefaultDomain();
        const context = requestContext();

        context.response.cookie(Cookie.create("first", "1").plain().domain("app.example.test").hostOnly());
        context.response.cookie(Cookie.create("second", "2").plain().hostOnly().domain("app.example.test"));
        await manager.flush(context);

        expect(setCookieHeaderFor(context, "first")).not.toContain("Domain=");
        expect(setCookieHeaderFor(context, "second")).toContain("Domain=app.example.test");
    });

    test("expiring a host-only cookie by name, as expireCookie() does, needs the same scope: hostOnly() expiry carries no Domain", async () =>
    {
        const manager = managerWithDefaultDomain();
        const context = requestContext();

        context.response.cookie(Cookie.create("visit", "").plain().hostOnly().maxAge(0));
        await manager.flush(context);

        expect(setCookieHeaderFor(context, "visit")).not.toContain("Domain=");
        expect(setCookieHeaderFor(context, "visit")).toContain("Max-Age=0");
    });
});
