/**
 * Matches a request host against the configured trusted-hosts allowlist
 * (`config('http').trustedHosts`). The host-axis companion to
 * {@link IpRange}: where `IpRange` answers "is this peer a trusted
 * proxy?", this answers "is this a public host we are willing to serve?".
 *
 * Two pattern forms, case-insensitive, with NO regex — so an
 * attacker-supplied `Host` header can never trigger catastrophic
 * backtracking:
 *  - **Exact host** — `shop.example.com` matches only `shop.example.com`.
 *  - **Leading-label wildcard** — `*.example.com` matches any subdomain
 *    (`api.example.com`, `a.b.example.com`) but NOT the apex
 *    `example.com`. List the apex separately if you want it.
 *
 * The wildcard suffix is stored WITH its leading dot (`.example.com`) and
 * a candidate must have at least one character before it, so
 * `*.example.com` can never match `evilexample.com` — the dot boundary is
 * the load-bearing part of the check.
 *
 * Comparison ignores any port (callers pass the port-less effective host,
 * e.g. `request.host()`) and is ASCII-case-insensitive, matching DNS
 * semantics.
 */
export class TrustedHostMatcher
{
    private readonly exactHosts: ReadonlySet<string>;
    private readonly wildcardSuffixes: readonly string[];

    public constructor(patterns: readonly string[])
    {
        const exactHosts = new Set<string>();
        const wildcardSuffixes: string[] = [];

        for (const pattern of patterns)
        {
            const normalised = pattern.trim().toLowerCase();

            if (normalised.length === 0)
            {
                continue;
            }

            if (normalised.startsWith("*."))
            {
                // Keep the leading dot ('.example.com') so the candidate
                // must be a strict subdomain, never the apex or a host
                // that merely ends in the same letters.
                wildcardSuffixes.push(normalised.slice(1));
            }
            else
            {
                exactHosts.add(normalised);
            }
        }

        this.exactHosts = exactHosts;
        this.wildcardSuffixes = wildcardSuffixes;
    }

    /**
     * Whether no patterns were configured. When empty, the trusted-host
     * firewall does not run and {@link matches} is never consulted.
     */
    public get isEmpty(): boolean
    {
        return this.exactHosts.size === 0 && this.wildcardSuffixes.length === 0;
    }

    /**
     * Whether `host` is permitted by the allowlist.
     */
    public matches(host: string): boolean
    {
        const candidate = host.trim().toLowerCase();

        if (candidate.length === 0)
        {
            return false;
        }

        if (this.exactHosts.has(candidate))
        {
            return true;
        }

        for (const suffix of this.wildcardSuffixes)
        {
            // `candidate.length > suffix.length` guarantees at least one
            // label before the dot, so the apex never matches a wildcard.
            if (candidate.length > suffix.length && candidate.endsWith(suffix))
            {
                return true;
            }
        }

        return false;
    }
}
