import type { Command } from "#voltis/modules/Console/Command";
import { BuildCommand } from "#voltis/modules/Console/Commands/BuildCommand";
import { CompileCommand } from "#voltis/modules/Console/Commands/CompileCommand";
import { DatabaseMigrateCommand } from "#voltis/modules/Console/Commands/DatabaseMigrateCommand";
import { DevCommand } from "#voltis/modules/Console/Commands/DevCommand";
import { KeyGenerateCommand } from "#voltis/modules/Console/Commands/KeyGenerateCommand";
import { KeyRotateCommand } from "#voltis/modules/Console/Commands/KeyRotateCommand";
import { QueueFailedCommand } from "#voltis/modules/Console/Commands/QueueFailedCommand";
import { QueueInstallTablesCommand } from "#voltis/modules/Console/Commands/QueueInstallTablesCommand";
import { QueueRestartCommand } from "#voltis/modules/Console/Commands/QueueRestartCommand";
import { QueueRetryCommand } from "#voltis/modules/Console/Commands/QueueRetryCommand";
import { QueueStartCommand } from "#voltis/modules/Console/Commands/QueueStartCommand";
import { QueueStatsCommand } from "#voltis/modules/Console/Commands/QueueStatsCommand";
import { QueueStatusCommand } from "#voltis/modules/Console/Commands/QueueStatusCommand";
import { QueueStopCommand } from "#voltis/modules/Console/Commands/QueueStopCommand";
import { QueueWorkCommand } from "#voltis/modules/Console/Commands/QueueWorkCommand";
import { ServeCommand } from "#voltis/modules/Console/Commands/ServeCommand";
import { ServerRestartCommand } from "#voltis/modules/Console/Commands/ServerRestartCommand";
import { ServerStartCommand } from "#voltis/modules/Console/Commands/ServerStartCommand";
import { ServerStatusCommand } from "#voltis/modules/Console/Commands/ServerStatusCommand";
import { SchemaValidateCommand } from "#voltis/modules/Console/Commands/SchemaValidateCommand";
import { ServerStopCommand } from "#voltis/modules/Console/Commands/ServerStopCommand";
import { AuthInstallTablesCommand } from "#voltis/modules/Console/Commands/AuthInstallTablesCommand";
import { AuthPruneCommand } from "#voltis/modules/Console/Commands/AuthPruneCommand";
import { MailInstallTableCommand } from "#voltis/modules/Console/Commands/MailInstallTableCommand";
import { MailPruneCommand } from "#voltis/modules/Console/Commands/MailPruneCommand";
import { SessionInstallTableCommand } from "#voltis/modules/Console/Commands/SessionInstallTableCommand";
import { SessionPruneCommand } from "#voltis/modules/Console/Commands/SessionPruneCommand";
import { SessionRevokeCommand } from "#voltis/modules/Console/Commands/SessionRevokeCommand";
import { GlobalFlagExtractor } from "#voltis/modules/Console/Parsing/GlobalFlagExtractor";
import { CommandCreateCommand } from "#voltis/modules/Console/Generators/CommandCreateCommand";
import { ControllerCreateCommand } from "#voltis/modules/Console/Generators/ControllerCreateCommand";
import { FacadeCreateCommand } from "#voltis/modules/Console/Generators/FacadeCreateCommand";
import { MiddlewareCreateCommand } from "#voltis/modules/Console/Generators/MiddlewareCreateCommand";
import { RequestCreateCommand } from "#voltis/modules/Console/Generators/RequestCreateCommand";
import { RepositoryCreateCommand } from "#voltis/modules/Console/Generators/RepositoryCreateCommand";
import { ResourceCreateCommand } from "#voltis/modules/Console/Generators/ResourceCreateCommand";
import { TableCreateCommand } from "#voltis/modules/Console/Generators/TableCreateCommand";
import type { CommandClass } from "#voltis/modules/Console/Types/CommandClass";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { Application } from "#voltis/modules/System/Application";

/**
 * The two execution tiers a framework-owned command can declare.
 *
 * `Bootless` commands run with no Application, no config tree, and no
 * `.env` — `build` runs in CI before secrets exist, and `key:generate`
 * must work precisely when boot would fail for a missing APP_KEY.
 * `Application` commands require the booted app.
 */
export const FrameworkCommandTier = {
    Bootless: "bootless",
    Application: "application",
} as const;

export type FrameworkCommandTier = (typeof FrameworkCommandTier)[keyof typeof FrameworkCommandTier];

export type FrameworkCommandCreationContext = {
    readonly serviceContainer: ServiceContainer | null;
    readonly application: Application | null;
    readonly basePath: string;
};

export type FrameworkCommandEntry = {
    readonly tier: FrameworkCommandTier;
    readonly commandClass: CommandClass;
    /**
     * Explicit factory — framework commands live outside the userland
     * AST scan roots, so the container's dependency map never sees
     * them; their dependencies are wired here by hand instead.
     */
    readonly create: (creationContext: FrameworkCommandCreationContext) => Command;
};

/**
 * The framework's own commands, keyed by command name. Every entry is
 * a statically imported class whose name comes from the
 * `defineSignature("...")` string literal — never from `.name` — so
 * the registry is minification-safe by construction.
 */
export class FrameworkCommandRegistry
{
    public static readonly displayName: string = "FrameworkCommandRegistry";

    private readonly entries: ReadonlyMap<string, FrameworkCommandEntry>;

    private constructor(entries: readonly FrameworkCommandEntry[])
    {
        const entriesByName = new Map<string, FrameworkCommandEntry>();

        for (const entry of entries)
        {
            entriesByName.set(entry.commandClass.signature.commandName, entry);
        }

        this.entries = entriesByName;
    }

    public static standard(): FrameworkCommandRegistry
    {
        return new FrameworkCommandRegistry([
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: CompileCommand,
                create: () => new CompileCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: BuildCommand,
                create: () => new BuildCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: ServeCommand,
                create: () => new ServeCommand(),
            },
            // Bootless because it only supervises: the server it starts
            // boots the app, and it must keep watching when the app's
            // current code would not boot, so the fix restarts the server.
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: DevCommand,
                create: () => new DevCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: QueueInstallTablesCommand,
                create: () => new QueueInstallTablesCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: SessionInstallTableCommand,
                create: () => new SessionInstallTableCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: SessionPruneCommand,
                create: () => new SessionPruneCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: SessionRevokeCommand,
                create: () => new SessionRevokeCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: MailInstallTableCommand,
                create: () => new MailInstallTableCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: AuthInstallTablesCommand,
                create: () => new AuthInstallTablesCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: AuthPruneCommand,
                create: () => new AuthPruneCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: MailPruneCommand,
                create: () => new MailPruneCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: QueueWorkCommand,
                create: () => new QueueWorkCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: QueueFailedCommand,
                create: () => new QueueFailedCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: QueueRetryCommand,
                create: () => new QueueRetryCommand(),
            },
            {
                tier: FrameworkCommandTier.Application,
                commandClass: QueueStatsCommand,
                create: () => new QueueStatsCommand(),
            },
            // The supervisor's commands are Bootless for the reasons the
            // server:* ones are: stop and status must work when the app's
            // current code would not boot, and the supervisor itself needs
            // neither the config nor the env, since each worker it starts
            // boots the app.
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: QueueStartCommand,
                create: () => new QueueStartCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: QueueStopCommand,
                create: () => new QueueStopCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: QueueRestartCommand,
                create: () => new QueueRestartCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: QueueStatusCommand,
                create: () => new QueueStatusCommand(),
            },
            // The server:* commands are Bootless by necessity, not
            // convenience: stop/status must work even when the app's
            // current code would not boot, and start has no business
            // paying a full boot just to spawn a child that boots anyway
            // (the single-instance guard arms in the child's own run()).
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: ServerStartCommand,
                create: () => new ServerStartCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: ServerStopCommand,
                create: () => new ServerStopCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: ServerStatusCommand,
                create: () => new ServerStatusCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: ServerRestartCommand,
                create: () => new ServerRestartCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: KeyGenerateCommand,
                create: () => new KeyGenerateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: KeyRotateCommand,
                create: () => new KeyRotateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: CommandCreateCommand,
                create: () => new CommandCreateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: ControllerCreateCommand,
                create: () => new ControllerCreateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: FacadeCreateCommand,
                create: () => new FacadeCreateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: MiddlewareCreateCommand,
                create: () => new MiddlewareCreateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: RequestCreateCommand,
                create: () => new RequestCreateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: TableCreateCommand,
                create: () => new TableCreateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: RepositoryCreateCommand,
                create: () => new RepositoryCreateCommand(),
            },
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: ResourceCreateCommand,
                create: () => new ResourceCreateCommand(),
            },
            // Bootless by design: it imports the app's schema files with no
            // config tree, no `.env` and no bound facades, and reports a file
            // that needs any of them rather than booting to satisfy it.
            {
                tier: FrameworkCommandTier.Bootless,
                commandClass: SchemaValidateCommand,
                create: () => new SchemaValidateCommand(),
            },
            // The basic migrations the MVP ships, replaced when full migrations land.
            {
                tier: FrameworkCommandTier.Application,
                commandClass: DatabaseMigrateCommand,
                create: () => new DatabaseMigrateCommand(),
            },
        ]);
    }

    public find(commandName: string): FrameworkCommandEntry | null
    {
        return this.entries.get(commandName) ?? null;
    }

    public findBootless(commandName: string): FrameworkCommandEntry | null
    {
        const entry = this.find(commandName);

        return entry !== null && entry.tier === FrameworkCommandTier.Bootless ? entry : null;
    }

    /**
     * Whether a command line names a bootless framework command, read as
     * the console reads it: the global flags taken out first, wherever
     * they are, then the first word left. `bun voltis` and an entry
     * file's `runFromCommandLine()` both decide through this, so a
     * command runs bootless through either or through neither.
     */
    public isBootlessInvocation(argumentVector: readonly string[]): boolean
    {
        const commandName = new GlobalFlagExtractor().extract(argumentVector).remainingArgv[0];

        return commandName !== undefined && this.findBootless(commandName) !== null;
    }

    public listEntries(): readonly FrameworkCommandEntry[]
    {
        return [...this.entries.values()];
    }

    public listCommandNames(): readonly string[]
    {
        return [...this.entries.keys()];
    }
}
