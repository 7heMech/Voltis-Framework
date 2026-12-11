import { TRUSTED_HEADER_NAMES } from "#voltis/modules/Http/Config/HttpConfig";
import type { TrustedHeaderName, TrustedProxyConfigShape, TrustedProxySetting } from "#voltis/modules/Http/Config/HttpConfig";
import { InvalidTrustedHeaderError } from "#voltis/modules/Http/TrustedProxy/Errors/InvalidTrustedHeaderError";
import { IpAddress } from "#voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { IpRange } from "#voltis/modules/Http/TrustedProxy/Ip/IpRange";
import { TrustedHostMatcher } from "#voltis/modules/Http/TrustedProxy/TrustedHostMatcher";

const TRUST_ALL_SENTINEL = "*";

// Derived from the single source of truth (TRUSTED_HEADER_NAMES) so the
// membership guard can never drift from the TrustedHeaderName type.
const TRUSTED_HEADER_NAME_SET = new Set<string>(TRUSTED_HEADER_NAMES);

/**
 * The boot-built, immutable trusted-proxy policy. Owns ALL parsing of
 * the `config('http')` values — userland `config/http.ts` only declares
 * raw strings (or arrays); the comma-splitting, `'*'` recognition, CIDR
 * parsing, and host-pattern compilation all happen here.
 *
 * The linchpin of the whole feature is {@link isTrustedProxy}: no
 * forwarded header is ever read unless the direct socket peer matches
 * this policy. With the default (no proxies configured) the gate can
 * never open, which is why the safe default is "trust nobody".
 */
export class TrustedProxyConfiguration
{
    private readonly trustAllProxies: boolean;
    private readonly trustedRanges: readonly IpRange[];
    private readonly trustedHeaderNames: ReadonlySet<TrustedHeaderName>;
    private readonly trustedHostMatcher: TrustedHostMatcher;
    private readonly hostAllowlistHasBareWildcardFlag: boolean;
    private readonly honoursForwardedHeaderFlag: boolean;
    private readonly honoursForwardedPrefixFlag: boolean;
    private readonly honoursRealIpHeaderFlag: boolean;
    private readonly maxForwardedForHopsValue: number;

    private constructor(
        trustAllProxies: boolean,
        trustedRanges: readonly IpRange[],
        trustedHeaderNames: ReadonlySet<TrustedHeaderName>,
        trustedHostPatterns: readonly string[],
        honoursForwardedHeaderFlag: boolean,
        honoursForwardedPrefixFlag: boolean,
        honoursRealIpHeaderFlag: boolean,
        maxForwardedForHopsValue: number
    )
    {
        this.trustAllProxies = trustAllProxies;
        this.trustedRanges = trustedRanges;
        this.trustedHeaderNames = trustedHeaderNames;
        this.trustedHostMatcher = new TrustedHostMatcher(trustedHostPatterns);
        this.hostAllowlistHasBareWildcardFlag = trustedHostPatterns.includes(TRUST_ALL_SENTINEL);
        this.honoursForwardedHeaderFlag = honoursForwardedHeaderFlag;
        this.honoursForwardedPrefixFlag = honoursForwardedPrefixFlag;
        this.honoursRealIpHeaderFlag = honoursRealIpHeaderFlag;
        this.maxForwardedForHopsValue = maxForwardedForHopsValue;
    }

    /**
     * Build the policy from the (possibly undefined) `config('http')`
     * object. Throws {@link InvalidCidrRangeError} (via {@link IpRange.parse})
     * on a malformed `trustedProxies` entry, and {@link InvalidTrustedHeaderError}
     * on an unrecognised `trustedHeaders` name — a typo in either must
     * fail the boot, never silently downgrade the app to "trust nobody"
     * (bad proxy) or "honour none of the proxy's headers" (bad header).
     */
    public static fromConfig(httpConfig: TrustedProxyConfigShape | undefined): TrustedProxyConfiguration
    {
        const proxyTokens = TrustedProxyConfiguration.normaliseTokens(httpConfig?.trustedProxies);
        const trustAllProxies = proxyTokens.includes(TRUST_ALL_SENTINEL);
        const trustedRanges: IpRange[] = [];

        if (trustAllProxies === false)
        {
            for (const token of proxyTokens)
            {
                trustedRanges.push(IpRange.parse(token));
            }
        }

        return new TrustedProxyConfiguration(
            trustAllProxies,
            trustedRanges,
            TrustedProxyConfiguration.resolveTrustedHeaderNames(httpConfig?.trustedHeaders),
            TrustedProxyConfiguration.normaliseTokens(httpConfig?.trustedHosts),
            httpConfig?.useForwardedHeader ?? false,
            httpConfig?.useForwardedPrefix ?? false,
            httpConfig?.useRealIpFallback ?? false,
            TrustedProxyConfiguration.normaliseMaxHops(httpConfig?.maxForwardedForHops)
        );
    }

    /**
     * The safe default: no proxies, no forwarded headers honoured, no host
     * allowlist. Used as the direct-connection fallback when an
     * `HttpRequest` is built without an injected resolver (unit tests).
     */
    public static disabled(): TrustedProxyConfiguration
    {
        return new TrustedProxyConfiguration(
            false,
            [],
            new Set(TRUSTED_HEADER_NAMES),
            [],
            false,
            false,
            false,
            0
        );
    }

    /**
     * THE GATE. Whether the direct socket peer is a configured trusted
     * proxy. Returns `false` for every address when no proxies are
     * configured, so forwarded headers are never consulted by default.
     */
    public isTrustedProxy(peer: IpAddress): boolean
    {
        if (this.trustAllProxies)
        {
            return true;
        }

        for (const range of this.trustedRanges)
        {
            if (range.contains(peer))
            {
                return true;
            }
        }

        return false;
    }

    public get hasTrustedProxies(): boolean
    {
        return this.trustAllProxies || this.trustedRanges.length > 0;
    }

    public get trustsAllProxies(): boolean
    {
        return this.trustAllProxies;
    }

    public trustsForwardedFor(): boolean
    {
        return this.trustedHeaderNames.has("for");
    }

    public trustsForwardedProto(): boolean
    {
        return this.trustedHeaderNames.has("proto");
    }

    public trustsForwardedHost(): boolean
    {
        return this.trustedHeaderNames.has("host");
    }

    public trustsForwardedPort(): boolean
    {
        return this.trustedHeaderNames.has("port");
    }

    /**
     * Whether a trusted-hosts allowlist is configured. When `true`, the
     * request pipeline runs the host firewall; when `false`, host
     * validation is skipped entirely.
     */
    public get hasTrustedHostAllowlist(): boolean
    {
        return this.trustedHostMatcher.isEmpty === false;
    }

    /**
     * Whether `host` is a member of the configured trusted-hosts allowlist
     * — a faithful membership predicate, symmetric with
     * {@link isTrustedProxy}. Returns `false` when the host is not listed
     * AND when no allowlist is configured (an empty allowlist has no
     * members).
     *
     * It deliberately does NOT fail open. The "no allowlist means no host
     * restriction" decision belongs to the caller, which must gate on
     * {@link hasTrustedHostAllowlist} first (as the kernel firewall does).
     * That way a caller who uses this predicate as a bare security gate
     * fails CLOSED (denies) rather than silently permitting every host.
     */
    public isTrustedHost(host: string): boolean
    {
        return this.trustedHostMatcher.matches(host);
    }

    /**
     * Whether the trusted-hosts allowlist contains a bare `*` token.
     *
     * Unlike `trustedProxies: '*'` (which genuinely means "trust every
     * peer"), a bare `*` in `trustedHosts` is almost always a mistake: it
     * does not start with `*.`, so it is stored as the literal exact host
     * `*` and matches no real `Host` header — arming a deny-all firewall
     * that rejects EVERY request with `400 untrusted_host`. That is the
     * fail-closed (safe) direction, but silent, so the boot surfaces it as
     * a warning. Use `*.example.com` for subdomains, or list exact hosts.
     */
    public get hostAllowlistHasBareWildcard(): boolean
    {
        return this.hostAllowlistHasBareWildcardFlag;
    }

    /**
     * Whether the RFC 7239 `Forwarded` header is honoured in preference to
     * the `X-Forwarded-*` family.
     */
    public get honoursRfc7239ForwardedHeader(): boolean
    {
        return this.honoursForwardedHeaderFlag;
    }

    /**
     * Whether a trusted proxy's `X-Forwarded-Prefix` is honoured as the
     * external base path.
     */
    public get honoursForwardedPrefix(): boolean
    {
        return this.honoursForwardedPrefixFlag;
    }

    /**
     * Whether nginx's `X-Real-IP` is consulted as a client-IP fallback
     * when `X-Forwarded-For` is absent.
     */
    public get honoursRealIpHeader(): boolean
    {
        return this.honoursRealIpHeaderFlag;
    }

    /**
     * The maximum number of forwarded-for hops to consider, or `0` for
     * unlimited.
     */
    public get maxForwardedForHops(): number
    {
        return this.maxForwardedForHopsValue;
    }

    /**
     * Whether the request pipeline must eagerly validate forwarded inputs
     * before dispatch — `true` when a trusted-hosts allowlist is
     * configured (host firewall) or RFC 7239 mode is active (conflict
     * rejection). `false` keeps resolution fully lazy, exactly as a
     * default app, so an unconfigured app pays no per-request cost.
     */
    public requiresEagerValidation(): boolean
    {
        return this.hasTrustedHostAllowlist || this.honoursRfc7239ForwardedHeader;
    }

    private static normaliseTokens(setting: TrustedProxySetting | undefined): string[]
    {
        if (setting === undefined)
        {
            return [];
        }

        const rawTokens = typeof setting === "string" ? setting.split(",") : [...setting];

        return rawTokens.map((token) => token.trim()).filter((token) => token.length > 0);
    }

    private static normaliseMaxHops(value: number | undefined): number
    {
        if (value === undefined || Number.isFinite(value) === false || value <= 0)
        {
            return 0;
        }

        return Math.floor(value);
    }

    private static resolveTrustedHeaderNames(
        setting: string | readonly TrustedHeaderName[] | undefined
    ): ReadonlySet<TrustedHeaderName>
    {
        if (setting === undefined)
        {
            return new Set(TRUSTED_HEADER_NAMES);
        }

        const rawTokens = typeof setting === "string" ? setting.split(",") : [...setting];
        const tokens = rawTokens.map((token) => token.trim().toLowerCase()).filter((token) => token.length > 0);

        // An empty restriction is treated as "no restriction" — the
        // common single-LB case honours all four.
        if (tokens.length === 0)
        {
            return new Set(TRUSTED_HEADER_NAMES);
        }

        const resolved = new Set<TrustedHeaderName>();

        for (const token of tokens)
        {
            // Fail loud on any unrecognised name, exactly as IpRange.parse
            // does for a malformed trustedProxies entry. A silently-dropped
            // typo would let a configured proxy open the gate while its
            // forwarded header is never honoured.
            if (TrustedProxyConfiguration.isTrustedHeaderName(token) === false)
            {
                throw new InvalidTrustedHeaderError(token);
            }

            resolved.add(token);
        }

        return resolved;
    }

    private static isTrustedHeaderName(value: string): value is TrustedHeaderName
    {
        return TRUSTED_HEADER_NAME_SET.has(value);
    }
}
