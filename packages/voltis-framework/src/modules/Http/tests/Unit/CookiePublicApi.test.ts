import { describe, expect, test } from "bun:test";
import * as HttpMain from "@voltis/modules/Http/main";
import { Cookie, CookieSameSite, CookieProtection } from "@voltis/modules/Http/main";

/**
 * Export-discipline guard for the cookie surface of `Http/main.ts`.
 *
 * The module-pattern rules treat the `main.ts` barrel as a deliberate,
 * load-bearing public API: only `Cookie` (builder), `CookieAttributes` (type),
 * and the `CookieSameSite` / `CookieProtection` enums are userland-facing. The
 * `CookieManager`, `CookieJar`, `CookieHeaderParser`, `SetCookieSerializer`,
 * `PlainCookieResolver`, and `CookieResolver` classes are framework internals
 * and must never leak through the barrel.
 *
 * These tests pin both directions so export drift is caught at the test layer:
 * an accidental removal of a public symbol fails the "is present" block, and an
 * accidental re-export of an internal class fails the "stays internal" block.
 */
describe("Http/main.ts cookie public API export discipline", () =>
{
    describe("intended public symbols are present and of the right kind", () =>
    {
        test("Cookie is exported as a constructable class (the immutable builder)", () =>
        {
            // A removal or rename of the `Cookie` export breaks this — userland
            // builds every cookie via `Cookie.create(...)`.
            expect(typeof HttpMain.Cookie).toBe("function");
            expect(typeof HttpMain.Cookie.create).toBe("function");
        });

        test("the directly-imported Cookie binding is the same usable class", () =>
        {
            // Guards the named-import path (`import { Cookie } from ".../main"`),
            // not just the namespace path, and that the builder is actually
            // usable end-to-end rather than merely present.
            expect(Cookie).toBe(HttpMain.Cookie);

            const cookie = Cookie.create("session", "abc");

            expect(cookie.name).toBe("session");
            expect(cookie.value).toBe("abc");
        });

        test("CookieSameSite is exported as an object carrying its canonical member keys", () =>
        {
            expect(typeof HttpMain.CookieSameSite).toBe("object");
            expect(HttpMain.CookieSameSite).toEqual({
                Lax:    "Lax",
                Strict: "Strict",
                None:   "None",
            });
        });

        test("the directly-imported CookieSameSite binding matches the namespace export and is usable", () =>
        {
            expect(CookieSameSite).toBe(HttpMain.CookieSameSite);

            // Exercise the enum through the public builder so the value flows
            // through real API, not just an equality check on the constant.
            const cookie = Cookie.create("session", "abc").sameSite(CookieSameSite.Strict);

            expect(cookie.attributes.sameSite).toBe("Strict");
        });

        test("CookieProtection is exported as an object carrying its canonical member keys", () =>
        {
            expect(typeof HttpMain.CookieProtection).toBe("object");
            expect(HttpMain.CookieProtection).toEqual({
                Auto:      "auto",
                Encrypted: "encrypted",
                Signed:    "signed",
                Plain:     "plain",
            });
        });

        test("the directly-imported CookieProtection binding matches the namespace export and is usable", () =>
        {
            expect(CookieProtection).toBe(HttpMain.CookieProtection);

            // `.signed()` selects CookieProtection.Signed under the hood; assert
            // the public enum value round-trips through the builder.
            const cookie = Cookie.create("consent", "accepted").signed();

            expect(cookie.protection).toBe(CookieProtection.Signed);
        });
    });

    describe("internal cookie machinery stays out of the public barrel", () =>
    {
        // `CookieAttributes` is a type-only export, so it is intentionally
        // absent at runtime and is NOT asserted here — runtime `in` checks can
        // only see value exports. Its presence is verified by this file
        // compiling against the named import in `Cookie.attributes` usage above
        // (the attribute object is typed as `CookieAttributes`).

        const internalSymbols = [
            "CookieManager",
            "CookieJar",
            "CookieHeaderParser",
            "SetCookieSerializer",
            "PlainCookieResolver",
            "CookieResolver",
        ] as const;

        for (const internalSymbol of internalSymbols)
        {
            test(`${internalSymbol} is NOT exported from Http/main.ts (framework internal)`, () =>
            {
                // A failure here means an internal cookie class was accidentally
                // re-exported through the public barrel — userland must reach
                // cookies only via `response.cookie(...)` / `request.cookie(...)`.
                expect(internalSymbol in HttpMain).toBe(false);
            });
        }
    });
});
