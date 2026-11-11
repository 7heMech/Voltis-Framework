import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ServerError } from "@voltis/modules/Server/Errors/ServerError";

export type PortInUseErrorOptions = {
    readonly hostname: string;
    readonly port: number;
    readonly cause: unknown;
};

/**
 * Thrown when the HTTP server's bind fails with EADDRINUSE. That code
 * does not always identify the cause: on macOS (verified on Bun 1.4.2)
 * an occupied port, an unassignable address and an unresolvable
 * hostname all report it. So the message names every likely cause
 * rather than asserting one the runtime cannot prove, and carries the
 * native error so nothing is lost to the wrapping. On Linux (1.4.2) the
 * address and hostname failures report their own codes and are
 * rethrown unwrapped. The single-instance guard runs before the bind,
 * so a genuine holder is never another instance of this application.
 */
export class PortInUseError extends ServerError
{
    public static override readonly displayName: string = "PortInUseError";

    public readonly hostname: string;

    public readonly port: number;

    public constructor(options: PortInUseErrorOptions)
    {
        const nativeErrorMessage = ThrownValueDescriber.messageOf(options.cause);

        super(
            `Cannot bind the HTTP server to ${options.hostname}:${options.port} — the address is already ` +
            `in use by another process, the hostname is not assignable on this machine, or the port ` +
            `requires elevated privileges (below 1024); the runtime does not always tell these apart. ` +
            `If a detached Voltis server might be running from this directory, 'bun voltis server:status' ` +
            `will say; a foreign holder shows with 'lsof -i :${options.port}'; otherwise check ` +
            `APP_HOSTNAME and APP_PORT. Native error: ${nativeErrorMessage}`,
            { cause: options.cause }
        );

        this.name = "PortInUseError";
        this.hostname = options.hostname;
        this.port = options.port;
    }
}
