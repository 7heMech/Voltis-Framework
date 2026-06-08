import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { IpAddress } from "@voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { ResolvedForwarding } from "@voltis/modules/Http/TrustedProxy/ResolvedForwarding";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { ForwardedFacts } from "@voltis/modules/Http/TrustedProxy/ForwardedFacts";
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
        const resolvedClient = this.resolveClientIps(input, facts);
        const scheme = this.resolveScheme(input, facts);
        const host = this.canonicaliseHost(this.resolveHost(input, facts));
        const port = this.resolvePort(input, facts, scheme);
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
     * downstream peel / overlay logic is source-agnostic.
     */
    private gatherForwardedFacts(input: ResolveInput): ForwardedFacts
    {
        if (this.configuration.honoursRfc7239ForwardedHeader)
        {
            const parsed = ForwardedHeaderParser.parse(input.headers.get("Forwarded"));

            return new ForwardedFacts(
                this.capForwardedForChain(parsed.forNodes),
                parsed.proto,
                parsed.host,
                parsed.host === null ? null : this.extractHostPort(parsed.host)
            );
        }

        return new ForwardedFacts(
            this.capForwardedForChain(this.gatherForwardedForChain(input.headers)),
            this.firstForwardedToken(input.headers.get("X-Forwarded-Proto")),
            this.firstForwardedToken(input.headers.get("X-Forwarded-Host")),
            this.firstForwardedToken(input.headers.get("X-Forwarded-Port"))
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
     * Bound the for-chain to `maxForwardedForHops` (when set), keeping the
     * hops CLOSEST to the server (rightmost) and dropping the excess
     * client-asserted left padding. Bounds parsing work against a forged
     * multi-kilobyte chain without rejecting the request.
     */
    private capForwardedForChain(forChain: readonly string[]): readonly string[]
    {
        const maxHops = this.configuration.maxForwardedForHops;

        if (maxHops > 0 && forChain.length > maxHops)
        {
            return forChain.slice(forChain.length - maxHops);
        }

        return forChain;
    }

    private resolveClientIps(
        input: ResolveInput,
        facts: ForwardedFacts
    ): { clientIp: string | null; clientIps: readonly string[] }
    {
        const rawPeerIp = input.rawPeerIp;

        // The gate guarantees a non-null, trusted peer here; stay
        // defensive regardless.
        if (rawPeerIp === null)
        {
            return { clientIp: null, clientIps: [] };
        }

        if (this.configuration.trustsForwardedFor() === false)
        {
            return { clientIp: rawPeerIp, clientIps: [rawPeerIp] };
        }

        if (facts.forChain.length === 0)
        {
            return { clientIp: rawPeerIp, clientIps: [rawPeerIp] };
        }

        const clientIps = this.normaliseAndFilterChain(facts.forChain, rawPeerIp);
        const clientIp = clientIps.length > 0 ? clientIps[0] : rawPeerIp;

        return { clientIp: clientIp, clientIps: clientIps };
    }

    /**
     * The forwarded-for peeling: walks the chain (with the known socket
     * peer appended on the right) from right to left, peeling off every
     * trusted-proxy hop; the first untrusted hop is the real client.
     * Returns the result CLIENT-FIRST. When every hop is trusted (an
     * all-internal chain) the left-most trusted hop is returned as a
     * best-effort client.
     */
    private normaliseAndFilterChain(forwardedForHops: readonly string[], rawPeerIp: string): readonly string[]
    {
        const hops = [...forwardedForHops, rawPeerIp];
        const normalised: Array<{ text: string; address: IpAddress }> = [];

        for (const rawHop of hops)
        {
            const bareHop = this.normaliseHop(rawHop);

            if (bareHop === null)
            {
                continue;
            }

            const address = IpAddress.tryParse(bareHop);

            if (address === null)
            {
                continue;
            }

            normalised.push({ text: bareHop, address: address });
        }

        let firstTrustedIp: string | null = null;

        for (let index = normalised.length - 1; index >= 0; index--)
        {
            const entry = normalised[index];

            if (this.configuration.isTrustedProxy(entry.address))
            {
                firstTrustedIp = entry.text;
                continue;
            }

            const clientAndLeft = normalised.slice(0, index + 1).map((item) => item.text);
            clientAndLeft.reverse();

            return clientAndLeft;
        }

        return firstTrustedIp === null ? [] : [firstTrustedIp];
    }

    /**
     * Normalise one forwarded-for hop to a bare IP string, or `null` if it
     * is not an address. Strips IPv6 brackets and any trailing `:port`,
     * and drops the RFC 7239 obfuscated (`_id`) and `unknown` tokens.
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

    private resolveScheme(input: ResolveInput, facts: ForwardedFacts): HttpScheme
    {
        if (this.configuration.trustsForwardedProto() === false)
        {
            return input.localScheme;
        }

        if (facts.proto === null)
        {
            return input.localScheme;
        }

        return facts.proto.toLowerCase() === "https" ? HttpScheme.Https : HttpScheme.Http;
    }

    private resolveHost(input: ResolveInput, facts: ForwardedFacts): string | null
    {
        if (this.configuration.trustsForwardedHost() === false)
        {
            return input.localHost;
        }

        if (facts.host === null)
        {
            return input.localHost;
        }

        // The effective host is allowlist-validated eagerly by the kernel's
        // trusted-host firewall (when an allowlist is configured); this
        // method only resolves the value.
        return this.stripHostPort(facts.host);
    }

    private resolvePort(input: ResolveInput, facts: ForwardedFacts, resolvedScheme: HttpScheme): number | null
    {
        if (this.configuration.trustsForwardedPort() && facts.port !== null)
        {
            const parsedPort = this.parsePort(facts.port);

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
        const protoHonoured = this.configuration.trustsForwardedProto() && facts.proto !== null;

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

    private firstForwardedToken(headerValue: string | null): string | null
    {
        if (headerValue === null)
        {
            return null;
        }

        const firstToken = headerValue.split(",")[0].trim();

        return firstToken.length > 0 ? firstToken : null;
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
