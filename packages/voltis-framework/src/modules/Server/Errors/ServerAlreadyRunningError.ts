import { ServerError } from "#voltis/modules/Server/Errors/ServerError";

export type ServerAlreadyRunningErrorOptions = {
    readonly existingPid: number;
    readonly pidFilePath: string;
};

/**
 * Thrown by the single-instance guard when `Application.run()` finds a
 * live process already holding this app directory's instance lock —
 * one app directory serves at most one HTTP server, whether it was
 * started in the foreground or detached via `server:start`.
 */
export class ServerAlreadyRunningError extends ServerError
{
    public static override readonly displayName: string = "ServerAlreadyRunningError";

    public readonly existingPid: number;

    public readonly pidFilePath: string;

    public constructor(options: ServerAlreadyRunningErrorOptions)
    {
        super(
            `Another instance of this application is already running — process ${options.existingPid} holds ` +
            `the instance lock at '${options.pidFilePath}'. ` +
            `Inspect it with 'bun voltis server:status', stop it with 'bun voltis server:stop', ` +
            `or remove the lock file if you are certain that process is not this application.`
        );

        this.name = "ServerAlreadyRunningError";
        this.existingPid = options.existingPid;
        this.pidFilePath = options.pidFilePath;
    }
}
