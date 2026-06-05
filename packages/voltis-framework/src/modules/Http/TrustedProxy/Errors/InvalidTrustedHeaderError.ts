import { TRUSTED_HEADER_NAMES } from "@voltis/modules/Http/Config/HttpConfig";
import { TrustedProxyError } from "@voltis/modules/Http/TrustedProxy/Errors/TrustedProxyError";

/**
 * Thrown by `TrustedProxyConfiguration.fromConfig` at boot when
 * `config('http').trustedHeaders` names a header that is not one of the
 * four recognised forwarded headers (`for`, `proto`, `host`, `port`).
 *
 * This fails the boot deliberately, mirroring the fail-loud posture of
 * {@link InvalidCidrRangeError} for a malformed `trustedProxies` entry. A
 * typo such as `'for,proto,frowarded'` would otherwise be dropped
 * silently — the proxy still opens the gate, but the mistyped header is
 * never honoured, presenting to the operator as "the framework ignores my
 * proxy headers". Surfacing it at boot makes the misconfiguration visible
 * immediately rather than as a silent, hard-to-diagnose downgrade.
 */
export class InvalidTrustedHeaderError extends TrustedProxyError
{
    public static override readonly displayName: string = "InvalidTrustedHeaderError";

    public override readonly code = "invalid-trusted-header" as const;
    public readonly headerName: string;

    public constructor(headerName: string, options?: { cause?: unknown })
    {
        const validNames = TRUSTED_HEADER_NAMES.join(", ");
        super(
            `Value ${JSON.stringify(headerName)} in config('http').trustedHeaders is not a recognised `
                + `forwarded header. Valid header names are: ${validNames}.`,
            options
        );
        this.name = "InvalidTrustedHeaderError";
        this.headerName = headerName;
    }
}
