import { HttpScheme } from "@voltis/modules/Http/Enums/HttpScheme";
import { IpAddress } from "@voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { ResolvedForwarding } from "@voltis/modules/Http/TrustedProxy/ResolvedForwarding";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";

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
 * Resolves a request's effective client IP, scheme, host, and port from
 * the `X-Forwarded-*` headers, gated by the trusted-proxy policy.
 *
 * ## The gate (security-critical)
 *
 * {@link resolve} computes `peerTrusted` exactly once. If the direct
 * socket peer is not a configured trusted proxy, EVERY forwarded value
 * is ignored and the local facts are returned unchanged. The
 * forwarded-reading helpers are only reachable from the trusted branch,
 * so no `X-Forwarded-*` header can influence the result on the untrusted
 * path. This is the whole defence against IP / scheme / host spoofing.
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
            const clientIps = input.rawPeerIp === null ? [] : [input.rawPeerIp];

            return new ResolvedForwarding(
                input.rawPeerIp,
                clientIps,
                input.localScheme,
                this.canonicaliseHost(input.localHost),
                input.localPort
            );
        }

        const resolvedClient = this.resolveClientIps(input);
        const scheme = this.resolveScheme(input);
        const host = this.canonicaliseHost(this.resolveHost(input));
        const port = this.resolvePort(input, scheme);

        return new ResolvedForwarding(resolvedClient.clientIp, resolvedClient.clientIps, scheme, host, port);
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

    private resolveClientIps(input: ResolveInput): { clientIp: string | null; clientIps: readonly string[] }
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

        const forwardedForValue = input.headers.get("X-Forwarded-For");

        if (forwardedForValue === null || forwardedForValue.trim().length === 0)
        {
            return { clientIp: rawPeerIp, clientIps: [rawPeerIp] };
        }

        const forwardedForHops = forwardedForValue
            .split(",")
            .map((hop) => hop.trim())
            .filter((hop) => hop.length > 0);

        const clientIps = this.normaliseAndFilterChain(forwardedForHops, rawPeerIp);
        const clientIp = clientIps.length > 0 ? clientIps[0] : rawPeerIp;

        return { clientIp: clientIp, clientIps: clientIps };
    }

    /**
     * The X-Forwarded-For peeling, walks the chain (with the known
     * socket peer appended on the right) from right to left, peeling off
     * every trusted-proxy hop; the first untrusted hop is the real
     * client. Returns the result CLIENT-FIRST. When every hop is trusted
     * (an all-internal chain) the left-most trusted hop is returned as a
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
     * Normalise one X-Forwarded-For hop to a bare IP string, or `null`
     * if it is not an address. Strips IPv6 brackets and any trailing
     * `:port`, and drops the RFC 7239 obfuscated (`_id`) and `unknown`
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

    private resolveScheme(input: ResolveInput): HttpScheme
    {
        if (this.configuration.trustsForwardedProto() === false)
        {
            return input.localScheme;
        }

        const forwardedProto = this.firstForwardedToken(input.headers.get("X-Forwarded-Proto"));

        if (forwardedProto === null)
        {
            return input.localScheme;
        }

        return forwardedProto.toLowerCase() === "https" ? HttpScheme.Https : HttpScheme.Http;
    }

    private resolveHost(input: ResolveInput): string | null
    {
        if (this.configuration.trustsForwardedHost() === false)
        {
            return input.localHost;
        }

        const forwardedHost = this.firstForwardedToken(input.headers.get("X-Forwarded-Host"));

        if (forwardedHost === null)
        {
            return input.localHost;
        }

        // TODO: trusted-hosts allowlist validation (Host-injection
        // hardening). Until that lands (config seam `trustedHosts`), this
        // host is trusted-proxy-asserted but NOT validated against an
        // allowlist — do not build security-sensitive absolute URLs from
        // `request.host()` yet. Deferred by design: the framework has no
        // live consumer that builds such URLs today.
        return this.stripHostPort(forwardedHost);
    }

    private resolvePort(input: ResolveInput, resolvedScheme: HttpScheme): number | null
    {
        if (this.configuration.trustsForwardedPort())
        {
            const forwardedPort = this.firstForwardedToken(input.headers.get("X-Forwarded-Port"));

            if (forwardedPort !== null)
            {
                const parsedPort = this.parsePort(forwardedPort);

                if (parsedPort !== null)
                {
                    return parsedPort;
                }
            }
        }

        // When the scheme came from a trusted X-Forwarded-Proto, the
        // public-facing port is that scheme's default unless an explicit
        // X-Forwarded-Port said otherwise (handled above). Gate on the
        // first forwarded TOKEN — exactly what resolveScheme uses — not
        // raw header presence: a present-but-empty `X-Forwarded-Proto`
        // (e.g. an unset nginx variable) leaves resolveScheme on the local
        // scheme, so the local port must win too rather than the scheme
        // default. `Headers.get` returns "" (not null) for such a header.
        const protoHonoured = this.configuration.trustsForwardedProto()
            && this.firstForwardedToken(input.headers.get("X-Forwarded-Proto")) !== null;

        if (protoHonoured)
        {
            return resolvedScheme === HttpScheme.Https ? 443 : 80;
        }

        return input.localPort;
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
     * Canonicalise the effective host so it composes into a URL authority
     * unambiguously: a bare IPv6 literal is wrapped in brackets (matching
     * `URL.hostname`), while an already-bracketed host, an IPv4 address,
     * or a domain passes through unchanged. This keeps the host the same
     * shape whether it came from the request URL (direct connection) or a
     * stripped `X-Forwarded-Host` (proxy), so `request.host()`,
     * `request.url.host`, and `request.url.httpHost` stay consistent and
     * never render a malformed `host:port` for an IPv6 literal.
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
