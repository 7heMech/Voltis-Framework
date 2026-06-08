import { TrustedProxyError } from "@voltis/modules/Http/TrustedProxy/Errors/TrustedProxyError";

/**
 * Surfaced by `request.trustedHost()` (thrown) and `request.tryTrustedHost()`
 * (as the `Result.error`) when the app has NOT configured a
 * `config('http').trustedHosts` allowlist.
 *
 * Those accessors exist to GUARANTEE the host has been validated against
 * the allowlist — the trusted-host firewall rejects a bad host with 400
 * before any handler runs, so inside a handler the value is provably safe.
 * Without an allowlist there is no such guarantee, so the accessor refuses
 * to hand back a host that is merely client- or proxy-asserted. This makes
 * a missing allowlist a loud, fail-fast misconfiguration rather than a
 * silent open-redirect / Host-injection risk in URL-building code.
 *
 * A library / mechanism failure (extends the module's `Error` base), so it
 * is a valid `Result.error` payload and, when thrown unhandled, renders as
 * a 500 — the correct signal for "this server is misconfigured for the
 * operation the developer asked for".
 */
export class TrustedHostNotConfiguredError extends TrustedProxyError
{
    public static override readonly displayName: string = "TrustedHostNotConfiguredError";

    public override readonly code = "trusted-host-not-configured" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "request.trustedHost() requires a trusted-hosts allowlist, but config('http').trustedHosts "
                + "is empty. Configure trustedHosts to validate the request Host against an allowlist, "
                + "or use request.host() if an unvalidated host is acceptable.",
            options
        );
        this.name = "TrustedHostNotConfiguredError";
    }
}
