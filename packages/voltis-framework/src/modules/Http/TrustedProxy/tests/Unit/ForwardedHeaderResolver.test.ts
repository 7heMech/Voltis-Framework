import { describe, expect, test } from "bun:test";

import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import type { ResolvedForwarding } from "@voltis/modules/Http/TrustedProxy/ResolvedForwarding";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import type { TrustedProxyConfigShape } from "@voltis/modules/Http/Config/HttpConfig";

function resolverFor(httpConfig: TrustedProxyConfigShape | undefined): ForwardedHeaderResolver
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

        test("junk and obfuscated hops LEFT of the client are never reached — the walk stops at the client, and they are left out of clientIps", () => {
            // Everything left of the client was written by the client, so the
            // walk never reads it; the informational clientIps list keeps only
            // the parseable addresses to the client's left, of which there are
            // none here.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-For": "unknown, _hidden, garbage, 203.0.113.5" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.clientIps).toEqual(["203.0.113.5"]);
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

    describe("the chain walk ends at a hop that names no address", () => {
        // Regression: a hop naming no address — `unknown`, an obfuscated `_id`,
        // garbage, a zone-scoped IPv6 literal — was skipped, so the walk read
        // the next hop to its LEFT. That hop was written by the client, who
        // could therefore pick their own IP: send "<chosen>, " ahead of a
        // proxy that reports its peer as `unknown`. The proxy that wrote such
        // a hop did not identify its peer, so nothing left of it is verifiable
        // and the client resolves to that reporting proxy.
        test("a trusted proxy reporting its peer as `unknown` ends the walk — the client is the proxy, never the address the client wrote before it", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-For": "203.0.113.5, unknown" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.clientIps).toEqual(["10.0.0.1"]);
        });

        test("an obfuscated `_id`, an unparseable token, and a zone-scoped IPv6 literal each end the walk the same way", () => {
            for (const unidentifiedHop of ["_hidden", "not-an-address", "fe80::1%eth0"])
            {
                const result = resolve(
                    resolverFor({ trustedProxies: "10.0.0.0/8" }),
                    "10.0.0.1",
                    { "X-Forwarded-For": `203.0.113.5, ${unidentifiedHop}` }
                );

                expect(result.clientIp).toBe("10.0.0.1");
                expect(result.clientIps).toEqual(["10.0.0.1"]);
            }
        });

        test("deeper in a chain, the client is the trusted hop that wrote the unidentified entry — not the socket peer, not the address left of it", () => {
            // 10.0.0.2 (peer) received from 10.0.0.1, which reported ITS peer
            // as unknown. The walk peels the peer, peels 10.0.0.1, stops at
            // `unknown`, and resolves to 10.0.0.1: the proxy that faced the
            // unidentified party. 9.9.9.9 to the left is the client's claim.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.2",
                { "X-Forwarded-For": "9.9.9.9, unknown, 10.0.0.1" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.clientIps).toEqual(["10.0.0.1"]);
        });

        test("in RFC 7239 mode a for=unknown element ends the walk the same way", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "for=203.0.113.5, for=unknown" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
        });

        test("an RFC 7239 element with no for= ends the walk, and its own proto / host are still honoured — the peer wrote them", () => {
            // The peer appended `proto=https;host=shop.example.com` without
            // naming its peer, so the client cannot be resolved past it — but
            // the values on that element are the peer's and are honoured.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "for=203.0.113.5;proto=http, proto=https;host=shop.example.com" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.scheme).toBe("https");
            expect(result.host).toBe("shop.example.com");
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

        test("X-Forwarded-Proto takes the LAST value — the nearest trusted proxy's — so a client-supplied first value cannot make a plain request look secure", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "https, http" }
            );

            expect(result.scheme).toBe("http");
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

    describe("which forwarded value is honoured — the legacy family reads each header's LAST value", () => {
        // Regression: the FIRST value was read. A client's own X-Forwarded-*
        // line travels ahead of the trusted proxy's, so behind a proxy that
        // adds a header line rather than replacing the header — the two lines
        // reach the handler joined, client's first — the client chose the
        // scheme, host and port. Proxies append, so the last value is always
        // the nearest trusted proxy's.
        test("a proxy's https appended after a client's http wins the scheme", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "http, https" }
            );

            expect(result.scheme).toBe("https");
            expect(result.isSecure).toBe(true);
        });

        test("the host and port likewise resolve to their last value, never the client's first", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Host": "evil.example, shop.example.com", "X-Forwarded-Port": "8080, 8443" }
            );

            expect(result.host).toBe("shop.example.com");
            expect(result.port).toBe(8443);
        });

        test("repeated header LINES resolve to the last line — the shape a proxy that adds a line produces once the lines are joined", () => {
            const result = resolverFor({ trustedProxies: "10.0.0.0/8" }).resolve({
                rawPeerIp: "10.0.0.1",
                headers: new Headers([
                    ["X-Forwarded-Proto", "https"],
                    ["X-Forwarded-Host", "evil.example"],
                    ["X-Forwarded-Port", "443"],
                    ["X-Forwarded-Proto", "http"],
                    ["X-Forwarded-Host", "shop.example.com"],
                    ["X-Forwarded-Port", "8080"],
                ]),
                localScheme: HttpScheme.Http,
                localHost: "internal.local",
                localPort: 80,
            });

            expect(result.scheme).toBe("http");
            expect(result.host).toBe("shop.example.com");
            expect(result.port).toBe(8080);
        });

        test("an empty last value counts as absent — the local facts win, and the walk never falls back to an earlier value", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Proto": "https, ", "X-Forwarded-Host": "evil.example, " },
                { scheme: HttpScheme.Http, host: "internal.local", port: 8080 }
            );

            expect(result.scheme).toBe("http");
            expect(result.host).toBe("internal.local");
            expect(result.port).toBe(8080);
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
            // The walk ends at the first junk hop from the right — the `_hidden`
            // the peer wrote — so the peer is the reporting proxy and the client.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-For": "unknown, garbage, _hidden" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.clientIps).toEqual(["10.0.0.1"]);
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

    describe("forwarded-for chain cap (maxForwardedForHops) — orientation and bounding", () => {
        test("the cap retains the server-closest hops; left-padding can never become the client", () => {
            // The cap keeps the RIGHTMOST (server-closest) `maxHops` entries of
            // the for-chain and discards the attacker-controlled left padding.
            // With maxForwardedForHops=2 the chain
            //   "9.9.9.9, 8.8.8.8, 7.7.7.7, 10.0.0.1"
            // is bounded to its last two entries ["7.7.7.7", "10.0.0.1"], the
            // trusted socket peer (10.0.0.2) is appended, and peeling from the
            // right strips the two trusted internal hops (peer + 10.0.0.1) to
            // land on 7.7.7.7 as the client. The forged 9.9.9.9 / 8.8.8.8 at
            // the head are dropped BEFORE peeling, so they can never be chosen.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", maxForwardedForHops: 2 }),
                "10.0.0.2",
                { "X-Forwarded-For": "9.9.9.9, 8.8.8.8, 7.7.7.7, 10.0.0.1" }
            );

            expect(result.clientIp).toBe("7.7.7.7");
            expect(result.clientIp).not.toBe("9.9.9.9");
            expect(result.clientIps).not.toContain("9.9.9.9");
            expect(result.clientIps).not.toContain("8.8.8.8");
        });

        test("bounding an over-long chain never rejects the request — it resolves to a server-closest value", () => {
            // A forged 50-hop chain of distinct public IPs, all to the left of
            // the single trusted internal hop. With a small cap the resolver
            // must still produce a result (never throw, never reject), and that
            // result must be the server-closest surviving public hop — NOT the
            // attacker's left-most padding.
            const forgedHead = Array.from({ length: 50 }, (_, index) => `203.0.113.${index + 1}`).join(", ");

            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", maxForwardedForHops: 3 }),
                "10.0.0.2",
                { "X-Forwarded-For": `${forgedHead}, 10.0.0.1` }
            );

            // cap=3 keeps ["203.0.113.49", "203.0.113.50", "10.0.0.1"]; peer
            // (10.0.0.2) appended; peeling strips the two internal hops, so the
            // client is the server-closest surviving public hop.
            expect(result.clientIp).toBe("203.0.113.50");
            expect(result.clientIp).not.toBe("203.0.113.1");
        });

        test("a cap of 0 (the default) means unlimited — the full chain is peeled", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", maxForwardedForHops: 0 }),
                "10.0.0.2",
                { "X-Forwarded-For": "203.0.113.5, 10.0.0.99, 10.0.0.1" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("a cap larger than the chain length leaves the chain untouched", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", maxForwardedForHops: 99 }),
                "10.0.0.2",
                { "X-Forwarded-For": "9.9.9.9, 203.0.113.5, 10.0.0.1" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.clientIps).toEqual(["203.0.113.5", "9.9.9.9"]);
        });

        test("a cap equal to the trusted-internal portion still surfaces the real client when it survives the cut", () => {
            // cap=2 on "203.0.113.5, 10.0.0.99, 10.0.0.1" keeps
            // ["10.0.0.99", "10.0.0.1"] — both internal — so peeling them all
            // (plus the peer) leaves an all-internal remainder and the
            // best-effort fallback is the left-most surviving trusted hop.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", maxForwardedForHops: 2 }),
                "10.0.0.2",
                { "X-Forwarded-For": "203.0.113.5, 10.0.0.99, 10.0.0.1" }
            );

            expect(result.clientIp).toBe("10.0.0.99");
            expect(result.clientIp).not.toBe("203.0.113.5");
        });
    });

    describe("X-Real-IP fallback (useRealIpFallback)", () => {
        test("X-Real-IP is the client when X-Forwarded-For is ABSENT and the fallback is opted in", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useRealIpFallback: true }),
                "10.0.0.1",
                { "X-Real-IP": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.clientIps).toEqual(["203.0.113.5"]);
        });

        test("X-Forwarded-For wins when BOTH it and X-Real-IP are present (XFF takes precedence)", () => {
            // X-Real-IP is a single-value nginx fallback; whenever the standard
            // chain header is present it is the source of truth and X-Real-IP
            // is never even consulted.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useRealIpFallback: true }),
                "10.0.0.1",
                { "X-Forwarded-For": "203.0.113.5", "X-Real-IP": "198.51.100.7" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.clientIp).not.toBe("198.51.100.7");
        });

        test("X-Real-IP is ignored when the fallback is NOT opted in (default off)", () => {
            // With no useRealIpFallback the header is invisible; the trusted
            // peer with no X-Forwarded-For resolves to the peer itself.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Real-IP": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.clientIp).not.toBe("203.0.113.5");
        });

        test("X-Real-IP from an UNtrusted peer is ignored — the gate closes before the header is read", () => {
            // Opting into the fallback never bypasses the trust gate: an
            // attacker connecting directly cannot set their own client IP via
            // X-Real-IP any more than via X-Forwarded-For.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useRealIpFallback: true }),
                "8.8.8.8",
                { "X-Real-IP": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("8.8.8.8");
            expect(result.clientIp).not.toBe("203.0.113.5");
        });

        test("X-Real-IP is ignored when trustedHeaders excludes 'for', even with the fallback opted in", () => {
            // The chain is gathered (X-Real-IP included) but `for` trust is the
            // downstream gate: with trustedHeaders='proto' the for-chain is
            // discarded and the client stays the socket peer.
            const result = resolve(
                resolverFor({
                    trustedProxies: "10.0.0.0/8",
                    useRealIpFallback: true,
                    trustedHeaders: "proto",
                }),
                "10.0.0.1",
                { "X-Real-IP": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.clientIp).not.toBe("203.0.113.5");
        });

        test("a whitespace-only X-Real-IP is treated as absent — the peer remains the client", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useRealIpFallback: true }),
                "10.0.0.1",
                { "X-Real-IP": "   " }
            );

            expect(result.clientIp).toBe("10.0.0.1");
        });

        test("an empty X-Forwarded-For falls through to X-Real-IP when opted in", () => {
            // `Headers.get` returns "" (not null) for a present-but-empty
            // header; gatherForwardedForChain treats a blank XFF as absent and
            // consults X-Real-IP next.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useRealIpFallback: true }),
                "10.0.0.1",
                { "X-Forwarded-For": "", "X-Real-IP": "203.0.113.5" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
        });
    });

    describe("X-Forwarded-Prefix (useForwardedPrefix)", () => {
        test("a trusted prefix is honoured and normalised to a single leading slash, no trailing slash", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedPrefix: true }),
                "10.0.0.1",
                { "X-Forwarded-Prefix": "api/v1/" }
            );

            expect(result.prefix).toBe("/api/v1");
        });

        test("a prefix already carrying a single leading slash passes through untouched", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedPrefix: true }),
                "10.0.0.1",
                { "X-Forwarded-Prefix": "/api" }
            );

            expect(result.prefix).toBe("/api");
        });

        test("a root-only prefix collapses to '' so it never double-slashes a generated URL", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedPrefix: true }),
                "10.0.0.1",
                { "X-Forwarded-Prefix": "/" }
            );

            expect(result.prefix).toBe("");
        });

        test("prefix is '' when prefix support is NOT opted in, even from a trusted peer", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                { "X-Forwarded-Prefix": "/api" }
            );

            expect(result.prefix).toBe("");
        });

        test("prefix is '' from an UNtrusted peer even with prefix support opted in (the gate)", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedPrefix: true }),
                "8.8.8.8",
                { "X-Forwarded-Prefix": "/api" }
            );

            expect(result.prefix).toBe("");
        });

        describe("injection-rejection canary — a hostile prefix fails closed to ''", () => {
            // A base path is a plain '/'-delimited mount point. Any character
            // that could inject a query, fragment, protocol-relative authority,
            // or a Windows path separator into a generated URL must collapse
            // the whole prefix to '' rather than be partially sanitised — the
            // same fail-closed stance as the host firewall.
            //
            // The control characters below are exactly those the WHATWG
            // `Headers` constructor still ACCEPTS into a field value, so each
            // genuinely reaches `resolvePrefix` and exercises its control-char
            // regex branch. NUL / CR / LF are forbidden in a header value and
            // are rejected one layer up by the HTTP header layer itself, so
            // they can never reach the resolver via a real request.
            const hostileCases: ReadonlyArray<{ readonly label: string; readonly prefix: string }> = [
                { label: "a query separator ('?')", prefix: "/api?evil=1" },
                { label: "a fragment separator ('#')", prefix: "/api#frag" },
                { label: "a protocol-relative authority ('//')", prefix: "//evil.example.com" },
                { label: "an embedded '//' sequence", prefix: "/api//v1" },
                { label: "a backslash", prefix: "/api\\admin" },
                { label: "an embedded space", prefix: "/api admin" },
                { label: "a tab (U+0009) control character", prefix: "/api\u0009admin" },
                { label: "a vertical-tab (U+000B) control character", prefix: "/api\u000badmin" },
                { label: "a form-feed (U+000C) control character", prefix: "/api\u000cadmin" },
                { label: "a unit-separator (U+001F) control character", prefix: "/api\u001fadmin" },
                { label: "a DEL (U+007F) control character", prefix: "/api\u007fadmin" },
            ];

            for (const hostileCase of hostileCases)
            {
                test(`${hostileCase.label} collapses the prefix to ''`, () => {
                    const result = resolve(
                        resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedPrefix: true }),
                        "10.0.0.1",
                        { "X-Forwarded-Prefix": hostileCase.prefix }
                    );

                    expect(result.prefix).toBe("");
                });
            }
        });

        test("a control character buried AFTER a legitimate-looking head still collapses the whole prefix", () => {
            // Pins that the rejection scans the ENTIRE trimmed prefix, not just
            // its first segment: a DEL byte after `/perfectly/legit/path` must
            // fail the whole value closed rather than be silently kept.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedPrefix: true }),
                "10.0.0.1",
                { "X-Forwarded-Prefix": "/perfectly/legit/path\x7Fhidden" }
            );

            expect(result.prefix).toBe("");
        });

        test("a whitespace-only prefix is treated as absent (resolves to '')", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedPrefix: true }),
                "10.0.0.1",
                { "X-Forwarded-Prefix": "   " }
            );

            expect(result.prefix).toBe("");
        });
    });

    describe("RFC 7239 Forwarded source selection (useForwardedHeader)", () => {
        test("in RFC 7239 mode the client comes from the Forwarded header's for= node", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "for=203.0.113.5;proto=https;host=api.example.com" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.scheme).toBe("https");
            expect(result.host).toBe("api.example.com");
        });

        test("in RFC 7239 mode the legacy X-Forwarded-* family is IGNORED when only Forwarded is sent", () => {
            // The edge contract in RFC 7239 mode is "send Forwarded, strip the
            // legacy family". When a request carries ONLY Forwarded, that is
            // the sole source — a lone X-Forwarded-* would not even be read.
            // Here we prove the inverse direction: with Forwarded present and
            // NO legacy header, resolution is driven purely by Forwarded.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "for=203.0.113.5;proto=https" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.scheme).toBe("https");
        });

        test("multiple Forwarded for= ELEMENTS peel like an X-Forwarded-For chain — internal hops stripped, client-most survives", () => {
            // RFC 7239 §4: elements are comma-separated and ordered client-first,
            // the same orientation as X-Forwarded-For. The Forwarded analogue of
            // the legacy multi-hop peel: 'for=203.0.113.5, for=10.0.0.1' from
            // trusted peer 10.0.0.2 yields the for-chain ["203.0.113.5",
            // "10.0.0.1"]; the peer is appended and peeling from the right strips
            // both trusted internal hops (10.0.0.2, 10.0.0.1) to land on the real
            // client. If the for= elements were not peeled per-element, the
            // internal 10.0.0.1 would leak through as the client.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.2",
                { "Forwarded": "for=203.0.113.5, for=10.0.0.1" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.clientIp).not.toBe("10.0.0.1");
        });

        test("a quoted IPv6 for= node is unquoted, de-ported and canonically bracketed", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "for=\"[2001:db8::5]:443\"" }
            );

            expect(result.clientIp).toBe("2001:db8::5");
        });

        test("an absent Forwarded header in RFC 7239 mode falls back to the local facts", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                {},
                { scheme: HttpScheme.Http, host: "internal.local", port: 8080 }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.scheme).toBe("http");
            expect(result.host).toBe("internal.local");
            expect(result.port).toBe(8080);
        });
    });

    describe("RFC 7239 — the honoured element is the one that named the client", () => {
        // Each proxy appends one element describing the request as IT
        // received it, so the element naming the client was written by the
        // outermost trusted proxy and is the one whose proto / host count.
        // Regression: proto / host were read from the FIRST element that
        // declared them — which, when a client sends its own Forwarded
        // header, is the client's.
        test("a client-injected element ahead of the proxy's is never read — even when it names the client's own real IP", () => {
            // The client knows its own address, so it forges an element naming
            // it with proto=http;host=evil.example. The proxy appends the
            // genuine element for the same address. Selecting by position from
            // the right lands on the proxy's element; matching for= against the
            // client IP would have found the forgery first.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "for=203.0.113.9;proto=http;host=evil.example, for=203.0.113.9;proto=https;host=shop.example.com" }
            );

            expect(result.clientIp).toBe("203.0.113.9");
            expect(result.scheme).toBe("https");
            expect(result.host).toBe("shop.example.com");
        });

        test("in a trusted chain the OUTERMOST proxy's element wins over an inner proxy's view of the same request", () => {
            // The edge (10.0.0.1) terminated TLS for the public host; the inner
            // balancer (the peer) saw plain http on an internal name. The
            // public-facing facts are the edge's.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.2",
                { "Forwarded": "for=203.0.113.9;proto=https;host=shop.example.com, for=10.0.0.1;proto=http;host=internal.lb" }
            );

            expect(result.clientIp).toBe("203.0.113.9");
            expect(result.scheme).toBe("https");
            expect(result.host).toBe("shop.example.com");
        });

        test("a value the honoured element omits falls back to the LOCAL fact — never borrowed from an inner element", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.2",
                { "Forwarded": "for=203.0.113.9;host=shop.example.com, for=10.0.0.1;proto=https" },
                { scheme: HttpScheme.Http, port: 8080 }
            );

            expect(result.host).toBe("shop.example.com");
            expect(result.scheme).toBe("http");
            expect(result.port).toBe(8080);
        });

        test("with for= not trusted, the NEAREST element — the peer's — is honoured, not the client-most one", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true, trustedHeaders: "proto,host" }),
                "10.0.0.1",
                { "Forwarded": "for=203.0.113.9;proto=http;host=evil.example, for=203.0.113.9;proto=https;host=shop.example.com" }
            );

            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.scheme).toBe("https");
            expect(result.host).toBe("shop.example.com");
        });

        test("an all-trusted chain honours the leftmost element — the outermost proxy's — beside its best-effort client", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.2",
                { "Forwarded": "for=10.0.0.5;proto=https;host=shop.example.com, for=10.0.0.1;proto=http;host=internal.lb" }
            );

            expect(result.clientIp).toBe("10.0.0.5");
            expect(result.scheme).toBe("https");
            expect(result.host).toBe("shop.example.com");
        });

        test("the chain cap bounds ELEMENTS, keeping the server-closest ones", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true, maxForwardedForHops: 1 }),
                "10.0.0.1",
                { "Forwarded": "for=9.9.9.9;proto=http, for=203.0.113.5;proto=https" }
            );

            expect(result.clientIp).toBe("203.0.113.5");
            expect(result.scheme).toBe("https");
        });
    });

    describe("RFC 7239 host port derivation (§5.3 — the port lives inside host=)", () => {
        // RFC 7239 has no dedicated port parameter: the public-facing port is
        // carried inside the `host=` authority. The port is derived from that
        // authority and routed through the same `resolvePort` gate as the
        // legacy `X-Forwarded-Port`. Regression guard: a `host=example.com:8443`
        // must resolve the port to 8443 — earlier the `:8443` was stripped off
        // the host with nothing reading it, so the port silently fell back to
        // the scheme default and RFC 7239 mode could not reflect a non-default
        // public port at all (a parity gap with the X-Forwarded-Port path).
        test("a port in the Forwarded host= authority is honoured — host=example.com:8443 → port 8443, host example.com", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "proto=https;host=example.com:8443" }
            );

            expect(result.port).toBe(8443);
            expect(result.host).toBe("example.com");
            expect(result.scheme).toBe("https");
        });

        test("an IPv6 Forwarded host carries its port in the authority — host=\"[2001:db8::1]:8443\" → port 8443, host [2001:db8::1]", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "proto=https;host=\"[2001:db8::1]:8443\"" }
            );

            expect(result.port).toBe(8443);
            expect(result.host).toBe("[2001:db8::1]");
        });

        test("a Forwarded host with no port falls back to the scheme default — host=example.com + proto=https → port 443", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "proto=https;host=example.com" }
            );

            expect(result.port).toBe(443);
            expect(result.host).toBe("example.com");
        });

        test("the derived host port honours trustsForwardedPort() — dropping 'port' from trustedHeaders drops it, uniform with the X-Forwarded-Port gate", () => {
            // The embedded RFC 7239 port flows through the same resolvePort gate
            // as X-Forwarded-Port. An operator who removes `port` from the
            // trusted-header set is saying "do not trust forwarded ports" —
            // honoured uniformly across both modes, so the :8443 is dropped and
            // the scheme default wins while the host (still trusted) resolves.
            const result = resolve(
                resolverFor({
                    trustedProxies: "10.0.0.0/8",
                    useForwardedHeader: true,
                    trustedHeaders: "for,proto,host",
                }),
                "10.0.0.1",
                { "Forwarded": "proto=https;host=example.com:8443" }
            );

            expect(result.port).toBe(443);
            expect(result.host).toBe("example.com");
        });

        test("an out-of-range host port fails safe to the scheme default — host=example.com:99999 → port 443, never a corrupt port", () => {
            // parsePort range-validates [1, 65535]; a numeric-but-invalid port is
            // rejected and resolution falls back to the scheme default rather
            // than honouring a corrupt value.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "proto=https;host=example.com:99999" }
            );

            expect(result.port).toBe(443);
            expect(result.host).toBe("example.com");
        });
    });

    describe("conflicting forwarded headers (RFC 7239 mode)", () => {
        test("hasConflictingForwardedHeaders is true when a trusted peer sends BOTH Forwarded and a legacy header", () => {
            // The ambiguity flag is the kernel firewall's trigger to reject the
            // request with 400. The resolver refuses to guess between the two
            // sources and resolves nothing from them, returning the safe local
            // facts with the flag set.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                {
                    "Forwarded": "for=203.0.113.5",
                    "X-Forwarded-For": "9.9.9.9",
                },
                { host: "internal.local" }
            );

            expect(result.hasConflictingForwardedHeaders).toBe(true);
            // Resolved nothing from the contradictory headers — local facts win.
            expect(result.clientIp).toBe("10.0.0.1");
            expect(result.clientIp).not.toBe("203.0.113.5");
            expect(result.clientIp).not.toBe("9.9.9.9");
            expect(result.host).toBe("internal.local");
        });

        test("the conflict short-circuit returns prefix '' even with prefix support on and an X-Forwarded-Prefix present", () => {
            // The conflict branch returns the safe local facts BEFORE any
            // forwarded value (including the prefix) is resolved. So a trusted
            // peer sending a Forwarded header AND a legacy X-Forwarded-* AND an
            // X-Forwarded-Prefix — with useForwardedPrefix on — must yield the
            // conflict flag and a '' prefix: the otherwise-honourable '/admin'
            // prefix is never resolved because the short-circuit fires first.
            // Pins that the prefix path is downstream of the conflict gate, not
            // resolved independently of it.
            const result = resolve(
                resolverFor({
                    trustedProxies: "10.0.0.0/8",
                    useForwardedHeader: true,
                    useForwardedPrefix: true,
                }),
                "10.0.0.1",
                {
                    "Forwarded": "for=203.0.113.5",
                    "X-Forwarded-For": "9.9.9.9",
                    "X-Forwarded-Prefix": "/admin",
                }
            );

            expect(result.hasConflictingForwardedHeaders).toBe(true);
            expect(result.prefix).toBe("");
        });

        test("a legacy X-Forwarded-Host alongside Forwarded also trips the conflict flag", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                {
                    "Forwarded": "for=203.0.113.5",
                    "X-Forwarded-Host": "evil.example.com",
                }
            );

            expect(result.hasConflictingForwardedHeaders).toBe(true);
        });

        test("hasConflictingForwardedHeaders is false when ONLY Forwarded is present (no conflict)", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                { "Forwarded": "for=203.0.113.5" }
            );

            expect(result.hasConflictingForwardedHeaders).toBe(false);
            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("hasConflictingForwardedHeaders is false when RFC 7239 mode is OFF, even with both headers present", () => {
            // Without useForwardedHeader the conflict check is never consulted —
            // the app is in legacy X-Forwarded-* mode and Forwarded is simply
            // ignored, so there is no ambiguity to flag.
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8" }),
                "10.0.0.1",
                {
                    "Forwarded": "for=198.51.100.7",
                    "X-Forwarded-For": "203.0.113.5",
                }
            );

            expect(result.hasConflictingForwardedHeaders).toBe(false);
            // Legacy mode: the X-Forwarded-For value is the source of truth.
            expect(result.clientIp).toBe("203.0.113.5");
        });

        test("a present-but-empty Forwarded header is not a conflict (no Forwarded value to contradict)", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "10.0.0.1",
                {
                    "Forwarded": "   ",
                    "X-Forwarded-For": "203.0.113.5",
                }
            );

            expect(result.hasConflictingForwardedHeaders).toBe(false);
        });

        test("an UNtrusted peer never trips the conflict flag — the gate closes before the check", () => {
            const result = resolve(
                resolverFor({ trustedProxies: "10.0.0.0/8", useForwardedHeader: true }),
                "8.8.8.8",
                {
                    "Forwarded": "for=203.0.113.5",
                    "X-Forwarded-For": "9.9.9.9",
                }
            );

            expect(result.hasConflictingForwardedHeaders).toBe(false);
            expect(result.clientIp).toBe("8.8.8.8");
        });
    });

    describe("public surface — isTrustedHost / hasTrustedHostAllowlist / requiresEagerValidation", () => {
        test("isTrustedHost returns true for a listed exact host and a matching wildcard subdomain", () => {
            const resolver = resolverFor({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "shop.example.com,*.cdn.example.com",
            });

            expect(resolver.isTrustedHost("shop.example.com")).toBe(true);
            expect(resolver.isTrustedHost("assets.cdn.example.com")).toBe(true);
        });

        test("isTrustedHost wildcard enforces the leading-dot boundary — apex and same-suffix impostor are both rejected", () => {
            // The wildcard suffix is stored WITH its leading dot ('.cdn.example.com')
            // and a candidate must be strictly longer, so a wildcard matches only a
            // real subdomain. This pins the security-load-bearing dot/length check:
            //  - 'assets.cdn.example.com' is a genuine subdomain  -> permitted
            //  - 'cdn.example.com' is the apex (no leading label)  -> rejected
            //  - 'evilcdn.example.com' ends in the same letters but the char before
            //    'cdn' is 'l', not '.', so it is NOT a subdomain   -> rejected
            // Were the boundary dropped (suffix matched as a bare endsWith of
            // 'cdn.example.com'), the impostor host would slip through the firewall.
            const resolver = resolverFor({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "*.cdn.example.com",
            });

            expect(resolver.isTrustedHost("assets.cdn.example.com")).toBe(true);
            expect(resolver.isTrustedHost("cdn.example.com")).toBe(false);
            expect(resolver.isTrustedHost("evilcdn.example.com")).toBe(false);
        });

        test("isTrustedHost returns false for a host that is not listed", () => {
            const resolver = resolverFor({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "shop.example.com",
            });

            expect(resolver.isTrustedHost("evil.example.com")).toBe(false);
        });

        test("isTrustedHost FAILS CLOSED on an empty allowlist — every host is rejected, never silently permitted", () => {
            // The membership predicate is symmetric with isTrustedProxy: an
            // empty allowlist has no members, so a caller using it as a bare
            // gate denies rather than permits. The "no allowlist => no host
            // restriction" decision belongs to the caller gating on
            // hasTrustedHostAllowlist first.
            const resolver = resolverFor({ trustedProxies: "10.0.0.0/8" });

            expect(resolver.isTrustedHost("anything.example.com")).toBe(false);
            expect(resolver.isTrustedHost("")).toBe(false);
        });

        test("hasTrustedHostAllowlist reports whether an allowlist is configured", () => {
            const withAllowlist = resolverFor({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "shop.example.com",
            });
            const withoutAllowlist = resolverFor({ trustedProxies: "10.0.0.0/8" });

            expect(withAllowlist.hasTrustedHostAllowlist).toBe(true);
            expect(withoutAllowlist.hasTrustedHostAllowlist).toBe(false);
        });

        test("requiresEagerValidation is true when a trusted-hosts allowlist is configured", () => {
            const resolver = resolverFor({
                trustedProxies: "10.0.0.0/8",
                trustedHosts: "shop.example.com",
            });

            expect(resolver.requiresEagerValidation()).toBe(true);
        });

        test("requiresEagerValidation is true when RFC 7239 mode is active (conflict rejection needs the eager pass)", () => {
            const resolver = resolverFor({
                trustedProxies: "10.0.0.0/8",
                useForwardedHeader: true,
            });

            expect(resolver.requiresEagerValidation()).toBe(true);
        });

        test("requiresEagerValidation is false for a default app (no allowlist, no RFC 7239) — resolution stays lazy", () => {
            // A plain app pays zero per-request overhead: neither a host
            // firewall nor a conflict check is needed, so the pipeline can
            // resolve lazily on first access.
            expect(resolverFor(undefined).requiresEagerValidation()).toBe(false);
            expect(resolverFor({ trustedProxies: "10.0.0.0/8" }).requiresEagerValidation()).toBe(false);
        });
    });

    describe("the gate, re-asserted across the new behaviours", () => {
        test("an UNtrusted peer ignores X-Real-IP, X-Forwarded-Prefix, and Forwarded all at once", () => {
            // One fixture exercising every new forwarded input through the
            // untrusted branch: none may leak past the gate. The local facts
            // are returned unchanged and the prefix stays ''.
            const result = resolve(
                resolverFor({
                    trustedProxies: "10.0.0.0/8",
                    useRealIpFallback: true,
                    useForwardedPrefix: true,
                    useForwardedHeader: true,
                }),
                "203.0.113.200",
                {
                    "X-Real-IP": "1.2.3.4",
                    "X-Forwarded-Prefix": "/api",
                    "Forwarded": "for=5.6.7.8;proto=https;host=evil.example.com",
                },
                { scheme: HttpScheme.Http, host: "internal.local", port: 8080 }
            );

            expect(result.clientIp).toBe("203.0.113.200");
            expect(result.clientIps).toEqual(["203.0.113.200"]);
            expect(result.prefix).toBe("");
            expect(result.scheme).toBe("http");
            expect(result.host).toBe("internal.local");
            expect(result.port).toBe(8080);
            expect(result.hasConflictingForwardedHeaders).toBe(false);
        });
    });
});
