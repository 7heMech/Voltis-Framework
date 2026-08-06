import type { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import type { LaunchReport } from "@voltis/modules/Console/ServerControl/DetachedServerLauncher";
import type { ServerProbeResult } from "@voltis/modules/Console/ServerControl/ServerHttpProbe";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";

export type LaunchRenderContext = {
    /** Whether `--dist` selected the entry — shapes the missing-entry guidance. */
    readonly distRequested: boolean;
};

/**
 * Turns a {@link LaunchReport} into terminal output and an exit code —
 * shared by `server:start` and `server:restart` so both render launches
 * identically. Error lines go through `io.error`, which always emits
 * (even under `--quiet`), keeping the boot-failures-are-loud contract.
 */
export class LaunchReportRenderer
{
    public static readonly displayName: string = "LaunchReportRenderer";

    private readonly io: ConsoleIo;

    public constructor(io: ConsoleIo)
    {
        this.io = io;
    }

    public render(report: LaunchReport, renderContext: LaunchRenderContext): number
    {
        switch (report.outcome)
        {
            case "started":
                return this.renderStarted(report);
            case "already-running":
                return this.renderAlreadyRunning(report);
            case "entry-missing":
                return this.renderEntryMissing(report, renderContext);
            case "boot-failed":
                return this.renderBootFailed(report);
            case "readiness-timed-out":
                return this.renderReadinessTimedOut(report);
        }
    }

    private renderStarted(report: Extract<LaunchReport, { outcome: "started" }>): number
    {
        this.io.newline();
        this.io.success(`Server running — pid ${report.pid}`);
        this.renderProbeLine(report.probe, report.url);
        this.io.comment(`Entry: ${this.io.sanitise(report.entryRelativePath)}`);

        for (const logFilePath of report.logFiles)
        {
            this.io.comment(`Log: ${this.io.sanitise(logFilePath)}`);
        }

        this.io.comment(`Console capture: ${report.capturePath}`);
        this.io.newline();
        this.io.commandHint(["bun voltis server:status", "bun voltis server:stop"], { lead: "Manage it with" });

        return ExitCode.Success;
    }

    private renderProbeLine(probe: ServerProbeResult, serverUrl: string): void
    {
        // The url is read from the status file — user-writable state, so
        // it is sanitised at the echo like every other file-sourced value.
        if (probe.outcome === "responded")
        {
            this.io.success(`HTTP responding at ${this.io.sanitise(serverUrl)} — ${probe.statusCode}, ${probe.latencyMs}ms`);

            return;
        }

        // The process is confirmed up (its own status record said so) —
        // an unreachable probe is a warning about reachability from this
        // machine, not a failed start.
        this.io.warn(
            `HTTP probe could not reach ${this.io.sanitise(serverUrl)} (${this.io.sanitise(probe.reason)}) — ` +
            "the process is up; verify reachability manually."
        );
    }

    private renderAlreadyRunning(report: Extract<LaunchReport, { outcome: "already-running" }>): number
    {
        this.io.error(`A server is already running from this directory (pid ${report.pid}).`);
        this.io.commandHint(["bun voltis server:status", "bun voltis server:stop"], { lead: "Inspect or stop it with" });

        return ExitCode.Failure;
    }

    private renderEntryMissing(
        report: Extract<LaunchReport, { outcome: "entry-missing" }>,
        renderContext: LaunchRenderContext
    ): number
    {
        if (renderContext.distRequested === true)
        {
            this.io.error(`The compiled bundle was not found at '${this.io.sanitise(report.attemptedPath)}'.`);
            this.io.commandHint("bun voltis build", { lead: "Build it first with" });

            return ExitCode.Failure;
        }

        this.io.error(`Entry file not found at '${this.io.sanitise(report.attemptedPath)}'.`);

        return ExitCode.Failure;
    }

    private renderBootFailed(report: Extract<LaunchReport, { outcome: "boot-failed" }>): number
    {
        this.io.error(
            report.exitCode !== null
                ? `The server exited during boot (exit code ${report.exitCode}) — nothing is left running.`
                : "The server exited during boot — nothing is left running."
        );
        this.renderCaptureTail(report.captureTail, report.capturePath);

        return ExitCode.Failure;
    }

    private renderReadinessTimedOut(report: Extract<LaunchReport, { outcome: "readiness-timed-out" }>): number
    {
        if (report.childTerminated === true)
        {
            this.io.error(
                `The server did not become ready within ${report.waitedMs}ms — ` +
                "it was shut down again; nothing is left running."
            );
        }
        else
        {
            this.io.error(
                `The server did not become ready within ${report.waitedMs}ms, and the child process could ` +
                "not be confirmed terminated — check for a surviving process manually."
            );
        }

        this.renderCaptureTail(report.captureTail, report.capturePath);

        return ExitCode.Failure;
    }

    private renderCaptureTail(captureTail: string, capturePath: string): void
    {
        if (captureTail !== "")
        {
            this.io.error("Child output:");

            // Sanitised per line: `sanitise` strips control characters
            // (including newlines), so a whole-tail pass would flatten
            // the child's banner into one unreadable line.
            for (const captureLine of captureTail.split("\n"))
            {
                this.io.error(this.io.sanitise(captureLine));
            }
        }

        this.io.comment(`Full output: ${capturePath}`);
    }
}
