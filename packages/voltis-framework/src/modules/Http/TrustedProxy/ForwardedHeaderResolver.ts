import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { IpAddress } from "@voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { ResolvedForwarding } from "@voltis/modules/Http/TrustedProxy/ResolvedForwarding";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { ForwardedFacts } from "@voltis/modules/Http/TrustedProxy/ForwardedFacts";
import { ForwardedHop } from "@voltis/modules/Http/TrustedProxy/ForwardedHop";
import { ForwardedHeaderParser } from "@voltis/modules/Http/TrustedProxy/Rfc7239/ForwardedHeaderParser";
import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";

/**
 * The per-request facts the resolver needs, gathered by the server: the
 * raw socket peer, the request headers, and the LOCAL scheme/host/port
 * (the server's own scheme and the authority parsed from the request
 * URL). The resolver overlays the forwarded values on top of these only
 * when the peer is trusted.
 */
export type ResolveInput = {
    readonly rawPeerIp: string | null;
    readonly headers: Headers;
    readonly localScheme: HttpScheme;
    readonly localHost: string | null;
    readonly localPort: number | null;
};

/**
 * The outcome of the forwarded-chain walk: the resolved client, the
 * client-first chain, and the hop whose forwarded values are honoured —
 * the one written by the outermost trusted proxy the walk could reach
 * (`null` when nothing was forwarded).
 */
type ClientResolution = {
    readonly clientIp: string | null;
    readonly clientIps: readonly string[];
    readonly honouredHop: ForwardedHop | null;
};

/**
 * The forwarded proto, host and port the overlay honours, selected once
 * per resolution from the honoured hop and the header-wide facts.
 */
type ForwardedValues = {
    readonly proto: string | null;
    readonly host: string | null;
    readonly port: string | null;
};

/**
 * Resolves a request's effective client IP, scheme, host, port, and
 * external base path from the `X-Forwarded-*` family or the RFC 7239
 * `Forwarded` header, gated by the trusted-proxy policy.
 *
 * ## The gate (security-critical)
 *
 * {@link resolve} computes `peerTrusted` exactly once. If the direct
 * socket peer is not a configured trusted proxy, EVERY forwarded value
 * (`X-Forwarded-*`, `Forwarded`, `X-Real-IP`, `X-Forwarded-Prefix`) is
 * ignored and the local facts are returned unchanged. The
 * forwarded-reading helpers are only reachable from the trusted branch,
 * so no header can influence the result on the untrusted path. This is
 * the whole defence against IP / scheme / host spoofing.
 *
 * ## Which forwarded value is honoured (security-critical)
 *
 * A forwarded value is only as trustworthy as the proxy that wrote it,
 * and a client can send forwarded headers of its own that every proxy
 * then carries along. Proxies append: each one writes to the right of
 * what it received, so a client's values sit LEFT of every trusted
 * proxy's. Resolution therefore reads from the right — from the trusted
 * peer inward — and never past the outermost trusted proxy's
 * contribution:
 *
 *   - the client is the first hop from the right that a trusted proxy
 *     named and that is not itself a trusted proxy ({@link walkForwardedChain});
 *   - RFC 7239 `proto` / `host` come from the element that named the
 *     client — written by the outermost trusted proxy — never from an
 *     element to its left, which only the client could have written;
 *   - the legacy `X-Forwarded-Proto` / `-Host` / `-Port` values, which
 *     carry no per-hop identity, resolve to their LAST value: the one the
 *     nearest trusted proxy wrote, whether it replaced the header, added
 *     a line, or appended a value ({@link lastForwardedToken}).
 *
 * Built once at boot from an immutable {@link TrustedProxyConfiguration}
 * and threaded into each request by the server. {@link disabled} returns
 * a direct-connection resolver (no proxies trusted) used as the fallback
 * when an `HttpRequest` is constructed without an injected resolver.
 */
export class ForwardedHeaderResolver
{
    private readonly configuration: TrustedProxyConfiguration;

    public constructor(configuration: TrustedProxyConfiguration)
    {
        this.configuration = configuration;
    }

    /**
     * A direct-connection resolver: trusts no proxies, so it always
     * returns the local facts. The default for request construction
     * without an injected resolver.
     */
    public static disabled(): ForwardedHeaderResolver
    {
        return new ForwardedHeaderResolver(TrustedProxyConfiguration.disabled());
    }

    /**
     * Resolve the effective forwarding facts for a request. Never throws
     * on malformed header data — bad hops are dropped, not raised.
     */
    public resolve(input: ResolveInput): ResolvedForwarding
    {
        const peerTrusted = this.peerIsTrusted(input.rawPeerIp);

        if (peerTrusted === false)
        {
            return this.localResolution(input, false);
        }

        // RFC 7239 mode: a trusted edge must send `Forwarded` and strip the
        // legacy `X-Forwarded-*` family. A request carrying both is
        // ambiguous — flag it for the kernel firewall (which rejects with
        // 400) and resolve nothing from the contradictory headers.
        if (this.configuration.honoursRfc7239ForwardedHeader && this.hasConflictingForwardedHeaders(input.headers))
        {
            return this.localResolution(input, true);
        }

        const facts = this.gatherForwardedFacts(input);
        const resolvedClient = this.resolveClient(input, facts);
        const forwarded = this.selectForwardedValues(facts, resolvedClient.honouredHop);
        const scheme = this.resolveScheme(input, forwarded);
        const host = this.canonicaliseHost(this.resolveHost(input, forwarded));
        const port = this.resolvePort(input, forwarded, scheme);
        const prefix = this.resolvePrefix(input);

        return new ResolvedForwarding(
            resolvedClient.clientIp,
            resolvedClient.clientIps,
            scheme,
            host,
            port,
            prefix,
            false
        );
    }

    /**
     * Whether an IP string is a trusted proxy under this resolver's
     * policy. A convenience for userland trust checks (rate-limiters,
     * audit middleware) that have the resolver injected. A malformed IP
     * string is never trusted.
     */
    public isTrustedProxy(ip: string): boolean
    {
        const address = IpAddress.tryParse(ip);

        if (address === null)
        {
            return false;
        }

        return this.configuration.isTrustedProxy(address);
    }

    /**
     * Whether `host` is a member of the configured trusted-hosts allowlist
     * — `false` when not listed or when no allowlist is configured (a
     * faithful membership predicate, symmetric with {@link isTrustedProxy}).
     * The kernel's trusted-host firewall pairs this with
     * {@link hasTrustedHostAllowlist} so it only rejects when an allowlist
     * is actually configured; used as a bare gate it fails CLOSED, never
     * open.
     */
    public isTrustedHost(host: string): boolean
    {
        return this.configuration.isTrustedHost(host);
    }

    /**
     * Whether a trusted-hosts allowlist is configured. Read by
     * `request.tryTrustedHost()` to decide whether a host can be
     * guaranteed allowlist-validated.
     */
    public get hasTrustedHostAllowlist(): boolean
    {
        return this.configuration.hasTrustedHostAllowlist;
    }

    /**
     * Whether the request pipeline must run the eager forwarded-request
     * firewall before dispatch. `false` keeps resolution lazy with zero
     * per-request overhead — exactly the behaviour of an app with no
     * allowlist and no RFC 7239 mode.
     */
    public requiresEagerValidation(): boolean
    {
        return this.configuration.requiresEagerValidation();
    }

    /**
     * Build the direct-connection / safe result from the local facts.
     * Used for the untrusted-peer path and the conflicting-headers path
     * (the latter additionally flags the conflict for the kernel firewall).
     */
    private localResolution(input: ResolveInput, hasConflictingForwardedHeaders: boolean): ResolvedForwarding
    {
        const clientIps = input.rawPeerIp === null ? [] : [input.rawPeerIp];

        return new ResolvedForwarding(
            input.rawPeerIp,
            clientIps,
            input.localScheme,
            this.canonicaliseHost(input.localHost),
            input.localPort,
            "",
            hasConflictingForwardedHeaders
        );
    }

    private peerIsTrusted(rawPeerIp: string | null): boolean
    {
        if (rawPeerIp === null)
        {
            return false;
        }

        const peer = IpAddress.tryParse(rawPeerIp);

        if (peer === null)
        {
            return false;
        }

        return this.configuration.isTrustedProxy(peer);
    }

    /**
     * Whether a trusted peer sent both the RFC 7239 `Forwarded` header and
     * any legacy `X-Forwarded-*` header. Only consulted in RFC 7239 mode.
     */
    private hasConflictingForwardedHeaders(headers: Headers): boolean
    {
        const forwarded = headers.get("Forwarded");

        if (forwarded === null || forwarded.trim().length === 0)
        {
            return false;
        }

        return headers.has("X-Forwarded-For")
            || headers.has("X-Forwarded-Proto")
            || headers.has("X-Forwarded-Host")
            || headers.has("X-Forwarded-Port");
    }

    /**
     * Gather the forwarded facts from whichever source the policy selects:
     * the RFC 7239 `Forwarded` header, or the `X-Forwarded-*` family. The
     * downstream chain walk / overlay logic is source-agnostic. An RFC 7239
     * element becomes one hop carrying its own proto / host / port; a
     * legacy hop names a node only, with proto / host / port gathered
     * header-wide as each header's last value.
     */
    private gatherForwardedFacts(input: ResolveInput): ForwardedFacts
    {
        if (this.configuration.honoursRfc7239ForwardedHeader)
        {
            const hops = ForwardedHeaderParser.parse(input.headers.get("Forwarded")).elements.map((element) =>
                new ForwardedHop(
                    element.forNode,
                    element.proto,
                    element.host,
                    element.host === null ? null : this.extractHostPort(element.host)
                )
            );

            return new ForwardedFacts(this.capForwardedForChain(hops), null, null, null);
        }

        const hops = this.gatherForwardedForChain(input.headers).map((node) => ForwardedHop.forNodeOnly(node));

        return new ForwardedFacts(
            this.capForwardedForChain(hops),
            this.lastForwardedToken(input.headers.get("X-Forwarded-Proto")),
            this.lastForwardedToken(input.headers.get("X-Forwarded-Host")),
            this.lastForwardedToken(input.headers.get("X-Forwarded-Port"))
        );
    }

    /**
     * The `X-Forwarded-For` hops, client-first. Falls back to nginx's
     * `X-Real-IP` (a single client IP) ONLY when `X-Forwarded-For` is
     * absent and the operator opted in. The result is still gated by
     * `for` trust downstream, so neither header is honoured from an
     * untrusted peer or when `for` is not trusted.
     */
    private gatherForwardedForChain(headers: Headers): readonly string[]
    {
        const forwardedForValue = headers.get("X-Forwarded-For");

        if (forwardedForValue !== null && forwardedForValue.trim().length > 0)
        {
            return forwardedForValue
                .split(",")
                .map((hop) => hop.trim())
                .filter((hop) => hop.length > 0);
        }

        if (this.configuration.honoursRealIpHeader)
        {
            const realIpValue = headers.get("X-Real-IP");

            if (realIpValue !== null && realIpValue.trim().length > 0)
            {
                return [realIpValue.trim()];
            }
        }

        return [];
    }

    /**
     * Bound the chain to `maxForwardedForHops` (when set), keeping the
     * hops CLOSEST to the server (rightmost) and dropping the excess
     * client-asserted left padding. Bounds parsing work against a forged
     * multi-kilobyte chain without rejecting the request.
     */
    private capForwardedForChain(hops: readonly ForwardedHop[]): readonly ForwardedHop[]
    {
        const maxHops = this.configuration.maxForwardedForHops;

        if (maxHops > 0 && hops.length > maxHops)
        {
            return hops.slice(hops.length - maxHops);
        }

        return hops;
    }

    /**
     * Resolve the client and the hop whose forwarded values are honoured.
     * When `for` is not trusted, or nothing was forwarded, the peer is the
     * client and the honoured hop is the nearest one — the rightmost,
     * which the peer wrote when it appended its element.
     */
    private resolveClient(input: ResolveInput, facts: ForwardedFacts): ClientResolution
    {
        const rawPeerIp = input.rawPeerIp;

        // The gate guarantees a non-null, trusted peer here; stay
        // defensive regardless.
        if (rawPeerIp === null)
        {
            return { clientIp: null, clientIps: [], honouredHop: null };
        }

        if (this.configuration.trustsForwardedFor() === false || facts.hops.length === 0)
        {
            const nearestHop = facts.hops.length > 0 ? facts.hops[facts.hops.length - 1] : null;

            return { clientIp: rawPeerIp, clientIps: [rawPeerIp], honouredHop: nearestHop };
        }

        return this.walkForwardedChain(facts.hops, rawPeerIp);
    }

    /**
     * The forwarded-chain walk. Hops run client-first, with the socket
     * peer as the implicit rightmost hop, and each hop was written by the
     * hop to its right. Walking right to left from the trusted peer, every
     * trusted-proxy hop is peeled; the first hop naming an address that is
     * not a trusted proxy is the real client, and that hop — written by
     * the outermost trusted proxy — is the one whose forwarded values are
     * honoured. The result is CLIENT-FIRST, with the client-asserted
     * addresses to the client's left kept for {@link ResolvedForwarding.clientIps}.
     *
     * A hop that names no usable address — `unknown`, an obfuscated `_id`,
     * an element without `for`, or anything unparseable — ENDS the walk:
     * the proxy that wrote it did not identify its own peer, so nothing to
     * its left can be attributed to a trusted proxy, and the client
     * resolves to that reporting proxy. Skipping such a hop would read the
     * next hop left, which only the client could have written. When every
     * hop is trusted (an all-internal chain) the leftmost trusted hop is
     * the best-effort client and its hop the honoured one.
     */
    private walkForwardedChain(hops: readonly ForwardedHop[], rawPeerIp: string): ClientResolution
    {
        let reportingProxyIp = rawPeerIp;

        for (let index = hops.length - 1; index >= 0; index--)
        {
            const hop = hops[index];
            const hopAddress = this.parseHopAddress(hop.node);

            if (hopAddress === null)
            {
                return { clientIp: reportingProxyIp, clientIps: [reportingProxyIp], honouredHop: hop };
            }

            if (this.configuration.isTrustedProxy(hopAddress.address))
            {
                reportingProxyIp = hopAddress.text;
                continue;
            }

            return {
                clientIp: hopAddress.text,
                clientIps: [hopAddress.text, ...this.clientAssertedAddressesLeftOf(hops, index)],
                honouredHop: hop,
            };
        }

        return { clientIp: reportingProxyIp, clientIps: [reportingProxyIp], honouredHop: hops[0] };
    }

    /**
     * The addresses the chain carries to the LEFT of the client, nearest
     * first — the client-asserted, less-trustworthy hops `clientIps`
     * exposes after the client itself. Unparseable entries are left out of
     * this informational list; they decide nothing.
     */
    private clientAssertedAddressesLeftOf(hops: readonly ForwardedHop[], clientIndex: number): readonly string[]
    {
        const addresses: string[] = [];

        for (let index = clientIndex - 1; index >= 0; index--)
        {
            const hopAddress = this.parseHopAddress(hops[index].node);

            if (hopAddress !== null)
            {
                addresses.push(hopAddress.text);
            }
        }

        return addresses;
    }

    /**
     * The address a hop names, normalised to a bare IP with its parsed
     * form, or `null` when the hop names nothing usable.
     */
    private parseHopAddress(node: string | null): { readonly text: string; readonly address: IpAddress } | null
    {
        if (node === null)
        {
            return null;
        }

        const bareHop = this.normaliseHop(node);

        if (bareHop === null)
        {
            return null;
        }

        const address = IpAddress.tryParse(bareHop);

        return address === null ? null : { text: bareHop, address: address };
    }

    /**
     * Normalise one forwarded-for hop to a bare IP string, or `null` if it
     * is not an address. Strips IPv6 brackets and any trailing `:port`,
     * and yields `null` for the RFC 7239 obfuscated (`_id`) and `unknown`
     * tokens.
     */
    private normaliseHop(rawHop: string): string | null
    {
        const value = rawHop.trim();

        if (value.length === 0)
        {
            return null;
        }

        if (value.toLowerCase() === "unknown" || value.startsWith("_"))
        {
            return null;
        }

        // Bracketed IPv6, optionally with a port: "[2001:db8::1]" or
        // "[2001:db8::1]:443".
        if (value.startsWith("["))
        {
            const closingIndex = value.indexOf("]");

            if (closingIndex === -1)
            {
                return null;
            }

            return value.slice(1, closingIndex);
        }

        let colonCount = 0;

        for (let index = 0; index < value.length; index++)
        {
            if (value[index] === ":")
            {
                colonCount++;
            }
        }

        if (colonCount === 0)
        {
            return value;
        }

        // A single colon is an IPv4 address with a port ("1.2.3.4:5678")
        // — strip the port. Two or more colons is a bracketless IPv6
        // literal, where a trailing group is NOT a port (RFC 3986), so
        // it is left intact.
        if (colonCount === 1)
        {
            return value.slice(0, value.indexOf(":"));
        }

        return value;
    }

    /**
     * The forwarded proto, host and port to honour. An RFC 7239 hop
     * carries its own, written by the trusted proxy that named the client;
     * a value it omits falls through to the header-wide fact, which is
     * `null` for that source, so it reaches the local fact and never
     * another element. Legacy hops carry none, so the header-wide facts —
     * each `X-Forwarded-*` header's last value — apply.
     */
    private selectForwardedValues(facts: ForwardedFacts, honouredHop: ForwardedHop | null): ForwardedValues
    {
        return {
            proto: honouredHop?.proto ?? facts.proto,
            host: honouredHop?.host ?? facts.host,
            port: honouredHop?.port ?? facts.port,
        };
    }

    private resolveScheme(input: ResolveInput, forwarded: ForwardedValues): HttpScheme
    {
        if (this.configuration.trustsForwardedProto() === false)
        {
            return input.localScheme;
        }

        if (forwarded.proto === null)
        {
            return input.localScheme;
        }

        return forwarded.proto.toLowerCase() === "https" ? HttpScheme.Https : HttpScheme.Http;
    }

    private resolveHost(input: ResolveInput, forwarded: ForwardedValues): string | null
    {
        if (this.configuration.trustsForwardedHost() === false)
        {
            return input.localHost;
        }

        if (forwarded.host === null)
        {
            return input.localHost;
        }

        // The effective host is allowlist-validated eagerly by the kernel's
        // trusted-host firewall (when an allowlist is configured); this
        // method only resolves the value.
        return this.stripHostPort(forwarded.host);
    }

    private resolvePort(input: ResolveInput, forwarded: ForwardedValues, resolvedScheme: HttpScheme): number | null
    {
        if (this.configuration.trustsForwardedPort() && forwarded.port !== null)
        {
            const parsedPort = this.parsePort(forwarded.port);

            if (parsedPort !== null)
            {
                return parsedPort;
            }
        }

        // When the scheme came from a trusted forwarded proto, the
        // public-facing port is that scheme's default unless an explicit
        // forwarded port said otherwise (handled above). Gate on the
        // resolved proto FACT — a present-but-empty forwarded proto leaves
        // resolveScheme on the local scheme, so the local port must win too
        // rather than the scheme default.
        const protoHonoured = this.configuration.trustsForwardedProto() && forwarded.proto !== null;

        if (protoHonoured)
        {
            return resolvedScheme === HttpScheme.Https ? 443 : 80;
        }

        return input.localPort;
    }

    /**
     * The external base path from a trusted `X-Forwarded-Prefix`, or `''`
     * when prefix support is off or the header is absent. Normalised to a
     * single leading slash with no trailing slash; a root-only prefix
     * collapses to `''` so it never double-slashes a generated URL.
     */
    private resolvePrefix(input: ResolveInput): string
    {
        if (this.configuration.honoursForwardedPrefix === false)
        {
            return "";
        }

        const prefixValue = input.headers.get("X-Forwarded-Prefix");

        if (prefixValue === null)
        {
            return "";
        }

        const trimmed = prefixValue.trim();

        if (trimmed.length === 0)
        {
            return "";
        }

        // Fail closed: a base path is a plain '/'-delimited mount point.
        // Reject anything carrying a query (`?`), fragment (`#`), backslash,
        // a control character / whitespace, or a `//` sequence — so a proxy
        // that forwards a client-supplied `X-Forwarded-Prefix` cannot inject
        // a query, fragment, or protocol-relative authority into a generated
        // URL (`request.url.full()` / `fullWithoutQuery()`). This mirrors the
        // host firewall's fail-closed stance for the sibling URL-authority
        // component; a legitimate prefix like `/api/v1` passes untouched.
        if (/[\u0000-\u0020\u007f?#\\]/.test(trimmed) || trimmed.includes("//"))
        {
            return "";
        }

        const normalised = normaliseRoutePath(trimmed);

        return normalised === "/" ? "" : normalised;
    }

    /**
     * The LAST comma-separated value of a legacy `X-Forwarded-Proto` /
     * `-Host` / `-Port` header — the one the nearest trusted proxy wrote.
     * Repeated header lines reach the handler joined in wire order, the
     * client's line first, and a proxy that appends a value writes it
     * last, so the last value is the proxy's whether it replaced the
     * header, added a line, or appended to one; a client-supplied first
     * value is never read. An empty last value counts as absent rather
     * than falling back leftwards.
     */
    private lastForwardedToken(headerValue: string | null): string | null
    {
        if (headerValue === null)
        {
            return null;
        }

        const tokens = headerValue.split(",");
        const lastToken = tokens[tokens.length - 1].trim();

        return lastToken.length > 0 ? lastToken : null;
    }

    private stripHostPort(host: string): string
    {
        if (host.startsWith("["))
        {
            const closingIndex = host.indexOf("]");

            if (closingIndex === -1)
            {
                return host;
            }

            return host.slice(1, closingIndex);
        }

        const firstColonIndex = host.indexOf(":");

        if (firstColonIndex === -1)
        {
            return host;
        }

        // Strip the port only for a single-colon "host:port". Multiple
        // colons with no brackets would be an (unusual) bracketless IPv6
        // host — leave it intact rather than corrupt it.
        if (firstColonIndex !== host.lastIndexOf(":"))
        {
            return host;
        }

        return host.slice(0, firstColonIndex);
    }

    /**
     * The port embedded in a host authority (`example.com:8443` →
     * `"8443"`, `[2001:db8::1]:8443` → `"8443"`), or `null` when none is
     * present. The exact complement of {@link stripHostPort}: the two use
     * identical bracket / single-colon rules to split a `host:port`
     * authority into its parts, so a bracketless IPv6 literal (all colons,
     * no port) yields `null` rather than a corrupt port.
     *
     * RFC 7239 carries the public-facing port inside the `host=` parameter
     * (§5.3) — there is no separate port parameter as there is with
     * `X-Forwarded-Port` — so this is how an RFC 7239 forwarded port
     * reaches `resolvePort`. The extracted token is still range-validated
     * by `parsePort`, so a non-numeric or out-of-range value fails safe to
     * the scheme default.
     */
    private extractHostPort(host: string): string | null
    {
        if (host.startsWith("["))
        {
            const closingIndex = host.indexOf("]");

            if (closingIndex === -1)
            {
                return null;
            }

            const afterBracket = host.slice(closingIndex + 1);

            if (afterBracket.startsWith(":") === false)
            {
                return null;
            }

            const port = afterBracket.slice(1);

            return port.length > 0 ? port : null;
        }

        const firstColonIndex = host.indexOf(":");

        if (firstColonIndex === -1)
        {
            return null;
        }

        // Multiple colons with no brackets are a bracketless IPv6 host, not
        // a `host:port` — there is no port to extract, matching
        // stripHostPort, which leaves such a host intact.
        if (firstColonIndex !== host.lastIndexOf(":"))
        {
            return null;
        }

        const port = host.slice(firstColonIndex + 1);

        return port.length > 0 ? port : null;
    }

    /**
     * Canonicalise the effective host so it composes into a URL authority
     * unambiguously: a bare IPv6 literal is wrapped in brackets (matching
     * `URL.hostname`), while an already-bracketed host, an IPv4 address,
     * or a domain passes through unchanged. This keeps the host the same
     * shape whether it came from the request URL (direct connection) or a
     * stripped `X-Forwarded-Host` / `Forwarded` host (proxy), so
     * `request.host()`, `request.url.host`, and `request.url.httpHost`
     * stay consistent and never render a malformed `host:port` for an
     * IPv6 literal.
     */
    private canonicaliseHost(host: string | null): string | null
    {
        if (host === null)
        {
            return null;
        }

        if (host.includes(":") && host.startsWith("[") === false)
        {
            return `[${host}]`;
        }

        return host;
    }

    private parsePort(value: string): number | null
    {
        if (/^[0-9]+$/.test(value) === false)
        {
            return null;
        }

        const port = Number(value);

        if (port < 1 || port > 65535)
        {
            return null;
        }

        return port;
    }
}
