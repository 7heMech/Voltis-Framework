import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

/**
 * Thrown by the HTTP kernel's trusted-host firewall when a request's
 * effective host is not in the configured `config('http').trustedHosts`
 * allowlist. The request is rejected with 400 before it is dispatched.
 *
 * The firewall validates the EFFECTIVE host — the same value
 * `request.host()` returns — so it covers both a direct `Host` header and
 * a trusted proxy's `X-Forwarded-Host`. It runs only when an allowlist is
 * configured; with no allowlist the firewall never runs and this is never
 * thrown.
 *
 * The client is told only `Untrusted Host`, in `clientMessage`. The
 * message, which names the host and the allowlist, is the server's own.
 *
 * Userland-targetable: map it on the HttpKernel's `exceptionHandlers` to
 * audit or customise the rejection (e.g. log the spoofed host).
 */
export class UntrustedHostException extends HttpException
{
    public static override readonly displayName: string = "UntrustedHostException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.BAD_REQUEST, "untrusted_host", message ?? "Untrusted Host", {
            cause: options?.cause,
            clientMessage: "Untrusted Host",
        });
        this.name = "UntrustedHostException";
    }
}
