import { describe, expect, test } from "bun:test";

import { ContentSecurityPolicyNonce } from "@voltis/modules/Http/SecurityHeaders/ContentSecurityPolicyNonce";

/**
 * A request's nonce is what lets the page's own inline scripts and
 * styles run under a content security policy, and nothing an attacker
 * injects. It must be unguessable: at least 128 random bits, new for
 * every request, and made only when something asks for it.
 */
describe("ContentSecurityPolicyNonce", () =>
{
    test("a nonce is 128 random bits written in base64, which is 24 characters a policy can hold", () =>
    {
        const value = ContentSecurityPolicyNonce.generate();

        expect(ContentSecurityPolicyNonce.BYTE_LENGTH).toBeGreaterThanOrEqual(16);
        expect(value).toMatch(/^[A-Za-z0-9+/]{22}==$/u);
        expect(Buffer.from(value, "base64")).toHaveLength(16);
    });

    test("ten thousand nonces never repeat", () =>
    {
        const values = new Set(Array.from({ length: 10_000 }, () => ContentSecurityPolicyNonce.generate()));

        expect(values.size).toBe(10_000);
    });

    test("one request's nonce is made at its first read and then stays the same; two requests' differ", () =>
    {
        const first = new ContentSecurityPolicyNonce();
        const second = new ContentSecurityPolicyNonce();

        expect(first.value).toBe(first.value);
        expect(first.value).not.toBe(second.value);
    });
});
