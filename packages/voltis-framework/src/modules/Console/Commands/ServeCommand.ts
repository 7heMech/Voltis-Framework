import packageDefinition from "../../../../package.json" with { type: "json" };

import { Command } from "@voltis/modules/Console/Command";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import type { Application } from "@voltis/modules/System/Application";
import type { BootCheckOutcome } from "@voltis/modules/Database/Types/BootCheckReport";
import type { Input } from "@voltis/modules/Console/Input/Input";
import type { BoxLine } from "@voltis/modules/Console/Io/BoxRenderer";
import { ShutdownConsoleReporter } from "@voltis/modules/Console/Rendering/ShutdownConsoleReporter";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { ReachableServerUrl } from "@voltis/modules/Console/ServerControl/ReachableServerUrl";

/**
 * Implements `voltis serve` — the canonical way to start the HTTP
 * server. The application is already booted by the time any
 * application-tier command runs, so this command only adds `run()`
 * (bind the socket, register the SIGINT/SIGTERM → graceful-shutdown
 * handlers) and renders the startup box.
 *
 * `handle()` deliberately never resolves: the server lives in the
 * event loop and `Application.run()`'s signal handlers own process
 * termination. That keeps the entry-file shape — `handleCommand`, then
 * `app.shutdown()`, then `process.exit` — safe for every command
 * shape: one-shot commands settle, drain, and exit; serve keeps the
 * process alive and never reaches the entry's close.
 */
export class ServeCommand extends Command
{
    public static override readonly displayName: string = "ServeCommand";

    public static readonly signature = defineSignature("serve")
        .flag("detached", {
            description: "Run as the detached background child of 'server:start' — terminal output is suppressed.",
        });

    public static readonly description = "Boot the application and start the HTTP server.";

    // handle() deliberately never settles — the process lives inside this
    // invocation until a shutdown signal exits it. No request scope is
    // opened for it: each HTTP request the server dispatches gets its own
    // frame from HttpKernel, and a command-level scope here would stay
    // active (store undisposed) for the whole process.
    public static override readonly runsInRequestScope: boolean = false;

    public async handle(input: Input<typeof ServeCommand.signature>): Promise<number>
    {
        const application = this.context.application;

        if (application === null)
        {
            this.fail("serve needs a booted Voltis application — run it from inside a Voltis project directory.");
        }

        // The shutdown narrative gives the database drain its own line, so
        // the reporter needs a lazy read of the manager's drain report —
        // resolved here, before run(), because the observer contract is
        // synchronous. The command is wired, so the container is the right
        // path to another module's service (never its global accessor).
        const databaseManager = await application.container.resolve(DatabaseManager);

        // The operator watches shutdown in this terminal: attach the
        // console progress reporter before the signal handlers (registered
        // by run()) can ever start a sequence. A detached child keeps the
        // reporter too — its lines land in the capture file, a useful
        // record of how the instance shut down.
        application.onShutdownProgress(
            new ShutdownConsoleReporter(this.io, () => databaseManager.shutdownReport())
        );

        application.run();

        // The startup box is operator décor; a detached child's stdout is
        // a capture file, and `server:start` renders its own checklist in
        // the terminal that matters.
        if (input.option("detached") === false)
        {
            await this.renderStartupBox(application);
        }

        return new Promise<number>(() => {
            // Intentionally pending forever — Application.run()'s signal
            // handlers perform graceful shutdown and exit the process.
        });
    }

    private async renderStartupBox(application: Application): Promise<void>
    {
        const environment = application.config<string>("app.environment") ?? "unknown";

        // serverUrl (← APP_HOSTNAME) and environment (← APP_ENV) come
        // from outside the process, so they pass through sanitise at
        // this render site like every Database row below — raw control
        // bytes could retitle the window, spoof rows, or break the
        // box's width measurement. The Local row is the address to open:
        // a server listening on every address shows 127.0.0.1.
        const boxLines: BoxLine[] = [
            { label: "Local", value: this.io.sanitise(ReachableServerUrl.of(application.serverUrl)) },
            { label: "Env", value: this.io.sanitise(environment) },
            { label: "Version", value: `voltis ${packageDefinition.version} · bun ${Bun.version}` },
            ...(await this.buildDatabaseBoxLines(application, environment)),
            await this.buildQueueBoxLine(application),
            "",
            "Press Ctrl+C to stop",
        ];

        this.io.newline();
        this.io.box("Voltis", boxLines);
        this.io.newline();
    }

    /**
     * The boot check's verdict, one line per configured connection —
     * and ALWAYS at least one line, so the operator never has to
     * wonder whether the database story was simply omitted. The
     * manager is resolved through the container (this command is
     * wired; the global accessor is the escape hatch for code that
     * is not). Every interpolated value originates outside the
     * process — config strings, server banners, error text — so each
     * one passes through `io.sanitise` at this render site.
     */
    private async buildDatabaseBoxLines(application: Application, environment: string): Promise<BoxLine[]>
    {
        const databaseManager = await application.container.resolve(DatabaseManager);
        const report = databaseManager.bootCheckReport();

        if (report === null)
        {
            return [{ label: "Database", value: "not checked" }];
        }

        if (report.kind === "not-configured")
        {
            return [{ label: "Database", value: "not configured" }];
        }

        if (report.kind === "check-off")
        {
            return report.connectionNames.map((connectionName) => ({
                label: "Database",
                value: `${this.io.sanitise(connectionName)} — bootCheck off`,
            }));
        }

        return report.outcomes.map((outcome) => ({
            label: "Database",
            value: this.describeBootCheckOutcome(outcome, report.outcomes, environment),
        }));
    }

    /**
     * The default queue connection and its driver, so an operator can see
     * whether jobs go to a worker or run inside the request. The connection's
     * name comes from config, so it passes through `io.sanitise` here.
     */
    private async buildQueueBoxLine(application: Application): Promise<BoxLine>
    {
        const queueManager = await application.container.resolve(QueueManager);
        const { connectionName, driverName } = queueManager.defaultConnection();

        return { label: "Queue", value: `${this.io.sanitise(connectionName)} — ${driverName} driver` };
    }

    private describeBootCheckOutcome(
        outcome: BootCheckOutcome,
        allOutcomes: readonly BootCheckOutcome[],
        environment: string
    ): string
    {
        // The side label only earns its place when the entry actually
        // splits into read and write probes.
        const sidesForConnection = allOutcomes.filter(
            (candidate) => candidate.connectionName === outcome.connectionName
        ).length;
        const connectionLabel = this.io.sanitise(outcome.connectionName)
            + (sidesForConnection > 1 ? ` (${outcome.side})` : "");

        if (outcome.status === "connected")
        {
            const unencryptedSuffix = environment === "production" && outcome.isEncrypted === false
                ? " (unencrypted)"
                : "";

            return `${connectionLabel} — ${this.io.sanitise(outcome.serverVersion ?? "unknown")} — ` +
                `connected (${outcome.durationMs}ms)${unencryptedSuffix}`;
        }

        if (outcome.status === "unsupported")
        {
            return `${connectionLabel} — ${this.io.sanitise(outcome.serverVersion ?? "unknown")} — unsupported: ` +
                this.io.sanitise(outcome.failureDetail ?? "no detail available");
        }

        return `${connectionLabel} — unreachable — continuing (bootCheck: warn): ` +
            this.io.sanitise(outcome.failureDetail ?? "no detail available");
    }
}
