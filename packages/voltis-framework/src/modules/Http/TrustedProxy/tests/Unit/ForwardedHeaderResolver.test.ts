import { describe, expect, test } from "bun:test";

import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import type { ResolvedForwarding } from "@voltis/modules/Http/TrustedProxy/ResolvedForwarding";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

function resolverFor(httpConfig: HttpConfigShape | undefined): ForwardedHeaderResolver
{
    return new ForwardedHeaderResolver(TrustedProxyConfiguration.fromConfig(httpConfig));
}

type LocalFacts = {
    readonly scheme?: HttpScheme;
    readonly host?: string | null;
    readonly port?: number | null;
};

function resolve(
    resolver: ForwardedHeaderResolver,
    peer: string | null,
    headers: Record<string, string> = {},
    local: LocalFacts = {}
): ResolvedForwarding
{
    return resolver.resolve({
        rawPeerIp: peer,
        headers: new Headers(headers),
        localScheme: local.scheme ?? HttpScheme.Http,
        localHost: local.host ?? "internal.local",
        localPort: local.port ?? 80,
    });
}

describe("ForwardedHeaderResolver", () => {
    describe("the trust gate — client IP", () => {
        test("with no trusted proxies, X-Forwarded-For is ignored and the client is the socket peer", () => {
            const result = resolve(resolverFor(undefined), "198.51.100.7", { "X-Forwarded-For": "1.2.3.4" });

            expect(result.clientIp).toBe("198.51.100.7");
            expect(result.clientIps).toEqual(["198.51.100.7"]);
        });

        test("a spoofed X-Forwarded-For from an UNtrusted peer is ignored (the bypass canary)", () => {
            // An attacker connecting directly is not a trusted proxy, so their
            // forged header must never set the client IP.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "8.8.8.8",
                { "X-Forwarded-For": "1.2.3.4" }
            );

            expect(result.clientIp).toBe("8.8.8.8");
        });

        test("a single trusted proxy yields the asserted client", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-For": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.clientIps).toEqual(["203.0.113.5"]);
        });

        test("a multi-hop chain peels every trusted hop from the right; first untrusted is the client", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.2",
                { "X-Forwarded-For": "203.0.113.5, 10.0.0.99, 10.0.0.1" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("untrusted hops to the left of the client are preserved, client-first", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.2",
                { "X-Forwarded-For": "9.9.9.9, 203.0.113.5, 10.0.0.1" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.clientIps).toEqual(["203.0.113.5", "9.9.9.9"]);
        });

        test("an all-internal chain falls back to the left-most trusted hop", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.2",
                { "X-Forwarded-For": "10.0.0.5, 10.0.0.1" }
            );

            expect(result.clientIp).toBe("10.0.0.5");
            expect(result.clientIps).toEqual(["10.0.0.5"]);
        });

        test("junk and obfuscated hops are dropped", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-For": "unknown, _hidden, garbage, 203.0.113.5" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("trust-all ('*') honours the forwarded client from any peer", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "*" }),
                "198.51.100.9",
                { "X-Forwarded-For": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("a trusted peer with no X-Forwarded-For resolves to the peer itself", () => {
            const result = resolve(resolverFor({ trustedProxies: "10.0.0.0/8" }), "10.0.0.1");

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.clientIps).toEqual(["10.0.0.1"]);
        });

        test("a null socket peer can never be trusted — clientIp null, clientIps empty", () => {
            const result = resolve(resolverFor({ trustedProxies: "*" }), null, { "X-Forwarded-For": "1.2.3.4" });

            expect(result.clientIp).toBeNull();
            expect(result.clientIps).toEqual([]);
        });
    });

    describe("hop normalisation (ports and IPv6 brackets)", () => {
        test("an IPv4 hop with a port has the port stripped", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-For": "203.0.113.5:51000" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("a bracketed IPv6 hop with a port is unwrapped and de-ported", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "2001:db8::/32" }),
                "2001:db8::1",
                { "X-Forwarded-For": "[2001:db8::5]:443" }
            );

            expect(result.clientIp).toBe("2001:db8::5");
        });

        test("a bracketless IPv6 hop is left intact (no trailing group is a port)", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "2001:db8::/32" }),
                "2001:db8::1",
                { "X-Forwarded-For": "2001:db8::5" }
            );

            expect(result.clientIp).toBe("2001:db8::5");
        });
    });

    describe("scheme / host / port resolution", () => {
        test("a trusted X-Forwarded-Proto sets the scheme and secure flag", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "https" },
                { scheme: HttpScheme.Http }
            );

            expect(result.scheme).toBe("https");
            expect(result.isSecure).toBe(true);
        });

        test("X-Forwarded-Proto takes the left-most (client-closest) token", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "https, http" }
            );

            expect(result.scheme).toBe("https");
        });

        test("proto is ignored when its header bit is not trusted", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", trustedHeaders: "for" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "https" },
                { scheme: HttpScheme.Http }
            );

            expect(result.scheme).toBe("http");
        });

        test("X-Forwarded-For can be ignored while X-Forwarded-Proto is honoured", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", trustedHeaders: "proto" }),
                "10.0.0.1",
                { "X-Forwarded-For": "203.0.113.5", "X-Forwarded-Proto": "https" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.scheme).toBe("https");
        });

        test("a trusted X-Forwarded-Host is used, with any port stripped", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Host": "api.example.com:8443" }
            );

            expect(result.host).toBe("api.example.com");
        });

        test("X-Forwarded-Port is used when present and trusted", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Port": "8443" }
            );

            expect(result.port).toBe(8443);
        });

        test("the port is derived from a honoured proto when no X-Forwarded-Port is sent", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "https" }
            );

            expect(result.port).toBe(443);
        });

        test("a present-but-empty X-Forwarded-Proto keeps the LOCAL port, not the scheme default", () => {
            // Regression: `Headers.get` returns "" (not null) for a header
            // that is present but empty — e.g. a trusted proxy forwarding
            // an unset nginx `$http_x_forwarded_proto`. The empty value
            // leaves the scheme on the local fact (http), so the port must
            // stay the local port (8080), NOT be forced to the http default
            // (80). Pins the PORT path: the scheme already falls back
            // correctly; the bug was the port being gated on raw header
            // presence rather than a non-empty forwarded token.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "" },
                { scheme: HttpScheme.Http, port: 8080 }
            );

            expect(result.scheme).toBe("http");
            expect(result.port).toBe(8080);
        });

        test("scheme, host, and port fall back to the local facts when nothing is forwarded", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                {},
                { scheme: HttpScheme.Http, host: "internal.local", port: 8080 }
            );

            expect(result.scheme).toBe("http");
            expect(result.host).toBe("internal.local");
            expect(result.port).toBe(8080);
        });

        test("an untrusted peer keeps the local scheme regardless of X-Forwarded-Proto", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "8.8.8.8",
                { "X-Forwarded-Proto": "https" },
                { scheme: HttpScheme.Http }
            );

            expect(result.scheme).toBe("http");
        });
    });

    describe("isTrustedProxy convenience", () => {
        test("returns true for a trusted IP, false for an untrusted or malformed one", () => {
            const resolver = resolverFor({ trustedProxies: "10.0.0.0/8" });

            expect(resolver.isTrustedProxy("10.1.2.3")).toBe(true);
            expect(resolver.isTrustedProxy("8.8.8.8")).toBe(false);
            expect(resolver.isTrustedProxy("not-an-ip")).toBe(false);
        });
    });

    describe("dual-stack / IPv4-mapped handling (the §R1 trap)", () => {
        test("an IPv4-mapped IPv6 peer opens the gate against an IPv4 CIDR", () => {
            // A dual-stack Bun socket can report a connecting IPv4 proxy as
            // ::ffff:10.0.0.1. It must still match the operator's IPv4 trust
            // list, or the gate silently never opens behind a real LB.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "::ffff:10.0.0.1",
                { "X-Forwarded-For": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("an IPv4-mapped hop in the chain is recognised as a trusted proxy and peeled", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.2",
                { "X-Forwarded-For": "203.0.113.5, ::ffff:10.0.0.1" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("an IPv4 client behind an IPv6 proxy resolves correctly", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "2001:db8::/32" }),
                "2001:db8::1",
                { "X-Forwarded-For": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });
    });

    describe("header folding and validation edges", () => {
        test("multiple X-Forwarded-For header lines fold into one ordered chain", () => {
            // RFC 7230 field-combining: repeated header lines arrive as one
            // comma-joined value via Headers.get; the peeling must treat them
            // as a single chain.
            const result = resolverFor({ trustedProxies: "10.0.0.0/8" }).resolve({
                rawPeerIp: "10.0.0.2",
                headers: new Headers([
                    ["X-Forwarded-For", "203.0.113.5"],
                    ["X-Forwarded-For", "10.0.0.99"],
                ]),
                localScheme: HttpScheme.Http,
                localHost: "internal.local",
                localPort: 80,
            });

            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("a chain of only junk hops falls back to the trusted socket peer", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-For": "unknown, garbage, _hidden" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
        });

        test("X-Forwarded-Proto is matched case-insensitively", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "HTTPS" }
            );

            expect(result.scheme).toBe("https");
        });

        test("an out-of-range, zero, or non-numeric X-Forwarded-Port is ignored (falls back to local)", () => {
            for (const badPort of ["0", "70000", "-1", "abc", "8443abc"])
            {
                const result = resolve(
                    resolverFor({ trustedProxies: "10.0.0.0/8" }),
                    "10.0.0.1",
                    { "X-Forwarded-Port": badPort },
                    { port: 8080 }
                );

                expect(result.port).toBe(8080);
            }
        });

        test("an explicit X-Forwarded-Port wins over the scheme-derived default", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "https", "X-Forwarded-Port": "8443" }
            );

            expect(result.scheme).toBe("https");
            expect(result.port).toBe(8443);
        });

        test("an IPv6 X-Forwarded-Host is de-ported and kept canonically bracketed (bracketed-with-port or bare)", () => {
            // Both spellings normalise to the same bracketed form so the host
            // composes into a URL authority unambiguously and matches the
            // bracketed shape the direct (URL.hostname) path produces.
            const fromBracketed = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Host": "[2001:db8::1]:8443" }
            );
            const fromBare = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Host": "2001:db8::1" }
            );

            expect(fromBracketed.host).toBe("[2001:db8::1]");
            expect(fromBare.host).toBe("[2001:db8::1]");
        });
    });
});
