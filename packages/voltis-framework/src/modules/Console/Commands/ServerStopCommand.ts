import { Command } from "@voltis/modules/Console/Command";
import { TargetPathResolver } from "@voltis/modules/Console/Generators/TargetPathResolver";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { DetachedServerStopper } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import type { StopReport } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * Implements `voltis server:stop` — SIGTERM the recorded instance, wait
 * out its own graceful-shutdown budget (self-reported via the status
 * file; `--timeout` overrides), escalate to SIGKILL only when the pid's
 * identity is corroborated, and sweep the instance files.
 *
 * Bootless tier by necessity: stopping must work even when the app's
 * current code would not boot. Idempotent — stopping a stopped server
 * is a success, because the goal state is already true.
 */
export class ServerStopCommand extends Command
{
    public static override readonly displayName: string = "ServerStopCommand";

    public static readonly signature = defineSignature("server:stop")
        .option("timeout", {
            description: "Maximum milliseconds to wait for graceful shutdown before escalating to SIGKILL.",
        });

    public static readonly description = "Gracefully stop the detached HTTP server.";

    public async handle(input: Input<typeof ServerStopCommand.signature>): Promise<number>
    {
        await new TargetPathResolver(this.context.basePath).assertVoltisAppRoot();

        const timeoutOverrideMs = this.parseTimeoutOption(input.option("timeout"));
        const stopper = new DetachedServerStopper({ basePath: this.context.basePath });

        const stopReport = await stopper.stop({
            ...(timeoutOverrideMs !== undefined ? { timeoutOverrideMs: timeoutOverrideMs } : {}),
        });

        return this.renderStopReport(stopReport);
    }

    private renderStopReport(report: StopReport): number
    {
        switch (report.outcome)
        {
            case "not-running":
                this.io.comment(
                    report.cleanedStaleFiles === true
                        ? "Server is not running — removed stale instance files."
                        : "Server is not running."
                );

                return Command.SUCCESS;

            case "stopped":
                if (report.forced === true)
                {
                    this.io.warn(
                        `Graceful shutdown did not finish within the wait — the server (pid ${report.pid}) ` +
                        `was force-killed after ${report.waitedMs}ms.`
                    );

                    return this.succeed("Server stopped (forced).");
                }

                return this.succeed(`Server stopped — pid ${report.pid}, ${report.waitedMs}ms.`);

            case "kill-skipped-uncorroborated":
                this.io.error(
                    `The server (pid ${report.pid}) survived SIGTERM for ${report.waitedMs}ms, and its identity ` +
                    "could not be corroborated from the status file — SIGKILL was not sent, because the pid may " +
                    "have been recycled to an unrelated process."
                );
                this.io.commandHint(`kill -9 ${report.pid}`, {
                    lead: "If you are certain it is the server, terminate it manually with",
                });

                return Command.FAILURE;

            case "still-running":
                this.io.error(
                    `The server (pid ${report.pid}) survived SIGKILL after ${report.waitedMs}ms — ` +
                    `inspect it manually with 'ps -p ${report.pid}'.`
                );

                return Command.FAILURE;

            case "unsignallable":
                this.io.error(
                    `Cannot signal pid ${report.pid}: ${this.io.sanitise(report.reason)} — ` +
                    "the process may belong to another user."
                );

                return Command.FAILURE;
        }
    }

    private parseTimeoutOption(rawTimeout: string | undefined): number | undefined
    {
        if (rawTimeout === undefined)
        {
            return undefined;
        }

        const parsedTimeout = Number(rawTimeout);

        if (Number.isSafeInteger(parsedTimeout) === false || parsedTimeout <= 0)
        {
            this.fail(
                `--timeout must be a positive integer of milliseconds, got '${this.io.sanitise(rawTimeout)}'.`,
                Command.INVALID
            );
        }

        return parsedTimeout;
    }
}
