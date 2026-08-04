import { ServerError } from "@voltis/modules/Server/Errors/ServerError";

export type PortInUseErrorOptions = {
    readonly hostname: string;
    readonly port: number;
    readonly cause: unknown;
};

/**
 * Thrown when the HTTP server cannot bind because the address is held
 * by another process. The single-instance guard runs before the bind,
 * so by the time this fires the holder is a *foreign* process — not
 * another instance of this application.
 */
export class PortInUseError extends ServerError
{
    public static override readonly displayName: string = "PortInUseError";

    public readonly hostname: string;

    public readonly port: number;

    public constructor(options: PortInUseErrorOptions)
    {
        super(
            `Cannot bind the HTTP server to ${options.hostname}:${options.port} — the address is already ` +
            `in use by another process. If a detached Voltis server might be running from this directory, ` +
            `'bun voltis server:status' will say; otherwise find the holder with 'lsof -i :${options.port}' ` +
            `or choose a different port via APP_PORT.`,
            { cause: options.cause }
        );

        this.name = "PortInUseError";
        this.hostname = options.hostname;
        this.port = options.port;
    }
}
