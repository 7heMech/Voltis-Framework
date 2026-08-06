import { ServerError } from "@voltis/modules/Server/Errors/ServerError";

export type PortInUseErrorOptions = {
    readonly hostname: string;
    readonly port: number;
    readonly cause: unknown;
};

/**
 * Thrown when the HTTP server cannot bind its address. The runtime
 * reports every socket-level bind failure with the same code, so the
 * cause may be an address held by a foreign process, a hostname this
 * machine cannot assign, or a privileged port — the message names all
 * three rather than asserting a cause the runtime cannot prove, and
 * carries the native error so nothing is lost to the wrapping. The
 * single-instance guard runs before the bind, so a genuine holder is
 * never another instance of this application.
 */
export class PortInUseError extends ServerError
{
    public static override readonly displayName: string = "PortInUseError";

    public readonly hostname: string;

    public readonly port: number;

    public constructor(options: PortInUseErrorOptions)
    {
        const nativeErrorMessage = options.cause instanceof Error
            ? options.cause.message
            : String(options.cause);

        super(
            `Cannot bind the HTTP server to ${options.hostname}:${options.port} — the address is already ` +
            `in use by another process, the hostname is not assignable on this machine, or the port ` +
            `requires elevated privileges (below 1024); the runtime reports all three the same way. ` +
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
