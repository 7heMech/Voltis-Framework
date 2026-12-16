import { describe, expect, test } from "bun:test";

import { CookiePrefix } from "#voltis/modules/Http/Cookies/CookiePrefix";

// The browser-enforced __Host- / __Secure- prefix rules (RFC 6265bis §4.1.3),
// centralised so the outbound validator (CookieManager) and the deletion
// builder (HttpResponse.expireCookie) agree on a single definition.
describe("CookiePrefix", () =>
{
    describe("requiresSecure — both prefixes demand the Secure attribute", () =>
    {
        test("is true for a __Host- name", () =>
        {
            expect(CookiePrefix.requiresSecure("__Host-session")).toBe(true);
        });

        test("is true for a __Secure- name", () =>
        {
            expect(CookiePrefix.requiresSecure("__Secure-session")).toBe(true);
        });

        test("is false for an unprefixed name", () =>
        {
            expect(CookiePrefix.requiresSecure("session")).toBe(false);
        });

        test("is case-sensitive — a lowercase __host- / __secure- does NOT qualify", () =>
        {
            // Prefixes match case-sensitively per the spec, so '__host-' is an
            // ordinary name with no special requirements. A loose (case-insensitive)
            // match here would force Secure onto a name the browser treats as
            // unprivileged — and force Path=/ where the caller's scope should apply.
            expect(CookiePrefix.requiresSecure("__host-session")).toBe(false);
            expect(CookiePrefix.requiresSecure("__secure-session")).toBe(false);
        });
    });

    describe("isHostScoped — only __Host- pins the fixed Path=/ host-only scope", () =>
    {
        test("is true for __Host-, false for __Secure- and unprefixed names", () =>
        {
            expect(CookiePrefix.isHostScoped("__Host-session")).toBe(true);
            expect(CookiePrefix.isHostScoped("__Secure-session")).toBe(false);
            expect(CookiePrefix.isHostScoped("session")).toBe(false);
        });
    });

    describe("isSecureScoped — only __Secure- (distinct from the stricter __Host-)", () =>
    {
        test("is true for __Secure-, false for __Host- and unprefixed names", () =>
        {
            expect(CookiePrefix.isSecureScoped("__Secure-session")).toBe(true);
            expect(CookiePrefix.isSecureScoped("__Host-session")).toBe(false);
            expect(CookiePrefix.isSecureScoped("session")).toBe(false);
        });
    });
});
