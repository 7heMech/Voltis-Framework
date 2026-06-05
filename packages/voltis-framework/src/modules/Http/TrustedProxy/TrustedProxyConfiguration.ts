import { TRUSTED_HEADER_NAMES } from "@voltis/modules/Http/Config/HttpConfig";
import type { HttpConfigShape, TrustedHeaderName, TrustedProxySetting } from "@voltis/modules/Http/Config/HttpConfig";
import { InvalidTrustedHeaderError } from "@voltis/modules/Http/TrustedProxy/Errors/InvalidTrustedHeaderError";
import { IpAddress } from "@voltis/modules/Http/TrustedProxy/Ip/IpAddress";
import { IpRange } from "@voltis/modules/Http/TrustedProxy/Ip/IpRange";

const TRUST_ALL_SENTINEL = "*";

// Derived from the single source of truth (TRUSTED_HEADER_NAMES) so the
// membership guard can never drift from the TrustedHeaderName type.
const TRUSTED_HEADER_NAME_SET = new Set<string>(TRUSTED_HEADER_NAMES);

/**
 * The boot-built, immutable trusted-proxy policy. Owns ALL parsing of
 * the `config('http')` values — userland `config/http.ts` only declares
 * raw strings (or arrays); the comma-splitting, `'*'` recognition, and
 * CIDR parsing all happen here.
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

    // Deferred-feature seams: parsed/stored now, consumed in a later
    // release. See HttpConfigShape for the contract.
    private readonly trustedHostPatterns: readonly string[];
    private readonly trustForwardedHeaderFlag: boolean;

    private constructor(
        trustAllProxies: boolean,
        trustedRanges: readonly IpRange[],
        trustedHeaderNames: ReadonlySet<TrustedHeaderName>,
        trustedHostPatterns: readonly string[],
        trustForwardedHeaderFlag: boolean
    )
    {
        this.trustAllProxies = trustAllProxies;
        this.trustedRanges = trustedRanges;
        this.trustedHeaderNames = trustedHeaderNames;
        this.trustedHostPatterns = trustedHostPatterns;
        this.trustForwardedHeaderFlag = trustForwardedHeaderFlag;
    }

    /**
     * Build the policy from the (possibly undefined) `config('http')`
     * object. Throws {@link InvalidCidrRangeError} (via {@link IpRange.parse})
     * on a malformed `trustedProxies` entry, and {@link InvalidTrustedHeaderError}
     * on an unrecognised `trustedHeaders` name — a typo in either must
     * fail the boot, never silently downgrade the app to "trust nobody"
     * (bad proxy) or "honour none of the proxy's headers" (bad header).
     */
    public static fromConfig(httpConfig: HttpConfigShape | undefined): TrustedProxyConfiguration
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
            httpConfig?.trustedHosts ?? [],
            httpConfig?.trustForwardedHeader ?? false
        );
    }

    /**
     * The safe default: no proxies, no forwarded headers honoured. Used
     * as the direct-connection fallback when an `HttpRequest` is built
     * without an injected resolver (unit tests).
     */
    public static disabled(): TrustedProxyConfiguration
    {
        return new TrustedProxyConfiguration(false, [], new Set(TRUSTED_HEADER_NAMES), [], false);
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

    public get trustedHostAllowlist(): readonly string[]
    {
        return this.trustedHostPatterns;
    }

    public get honoursRfc7239ForwardedHeader(): boolean
    {
        return this.trustForwardedHeaderFlag;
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
