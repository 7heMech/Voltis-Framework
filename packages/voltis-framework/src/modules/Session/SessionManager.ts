import type { SessionTableInstaller } from "@voltis/modules/Session/Drivers/Database/SessionTableInstaller";
import type { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import type { SessionSettings } from "@voltis/modules/Session/SessionSettings";

/**
 * The session store as code outside a request reaches it: a job, a
 * command, or a controller managing a user's devices.
 *
 * TODO: listing a user's sessions, revoking them and pruning expired ones
 * arrive with the commands and the scheduled prune that use them.
 */
export class SessionManager
{
    public static readonly displayName: string = "SessionManager";

    public constructor(
        private readonly settings: SessionSettings,
        private readonly driverSource: SessionDriverSource
    ) {}

    /** Whether `session.enabled` is on. */
    public get isEnabled(): boolean
    {
        return this.settings.isEnabled;
    }

    /** The installer `session:install-table` runs, over the configured table and connection. */
    public async tableInstaller(): Promise<SessionTableInstaller>
    {
        return await this.driverSource.tableInstaller();
    }
}
