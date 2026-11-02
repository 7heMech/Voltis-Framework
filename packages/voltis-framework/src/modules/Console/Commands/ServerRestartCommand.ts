import { existsSync } from "node:fs";

import type { Input } from "@voltis/modules/Console/Input/Input";
import { DetachedServerLauncher } from "@voltis/modules/Console/ServerControl/DetachedServerLauncher";
import { DetachedServerStopper } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import type { StopReport } from "@voltis/modules/Console/ServerControl/DetachedServerStopper";
import { LaunchReportRenderer } from "@voltis/modules/Console/ServerControl/LaunchReportRenderer";
import { ServerControlCommand } from "@voltis/modules/Console/ServerControl/ServerControlCommand";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * Implements `voltis server:restart` — stop the running instance (when
 * there is one), then start again. Composes the stop and launch engines
 * directly rather than invoking the sibling commands, so it owns one
 * coherent narrative. A stop that cannot guarantee the old instance is
 * gone aborts the restart — starting over a half-dead server would trip
 * the single-instance guard with a confusing message.
 */
export class ServerRestartCommand extends ServerControlCommand
{
    public static override readonly displayName: string = "ServerRestartCommand";

    public static readonly signature = defineSignature("server:restart")
        .option("entry", { description: "Entry file to run, relative to the app root (default: main.ts)." })
        .flag("dist", { description: "Run the compiled bundle at dist/main.compiled.js instead of main.ts." })
        .option("timeout", {
            description: "Maximum milliseconds to wait for the old instance's graceful shutdown before escalating.",
        });

    public static readonly description = "Restart the detached HTTP server — stop the running instance, then start again.";

    public async handle(input: Input<typeof ServerRestartCommand.signature>): Promise<number>
    {
        await this.assertVoltisAppRoot();

        // The entry is judged BEFORE the stop half — its flags, and that its
        // file exists — so a restart never stops a healthy server and then
        // refuses to start again.
        const distRequested = input.option("dist");
        const entry = this.resolveServerEntry(input.option("entry") ?? null, distRequested);

        const timeoutOverrideMs = this.parseTimeoutOption(input.option("timeout"));

        if (existsSync(entry.absolutePath) === false)
        {
            return new LaunchReportRenderer(this.io).render(
                { outcome: "entry-missing", attemptedPath: entry.absolutePath },
                { distRequested: distRequested }
            );
        }

        const stopper = new DetachedServerStopper({ basePath: this.context.basePath });

        const stopReport = await stopper.stop({
            ...(timeoutOverrideMs !== undefined ? { timeoutOverrideMs: timeoutOverrideMs } : {}),
        });

        this.renderStopOutcome(stopReport);

        this.io.info(`Starting detached server from '${this.io.sanitise(entry.relativePath)}'...`);

        const launchReport = await new DetachedServerLauncher({ basePath: this.context.basePath })
            .launch({ entry: entry });

        return new LaunchReportRenderer(this.io).render(launchReport, { distRequested: distRequested });
    }

    /** Renders the stop half; aborts the restart when the old instance may still be alive. */
    private renderStopOutcome(report: StopReport): void
    {
        switch (report.outcome)
        {
            case "not-running":
                this.io.comment("Server was not running — starting fresh.");

                return;

            case "stopped":
                if (report.forced === true)
                {
                    this.io.warn(
                        `Graceful shutdown did not finish within the wait — the old instance (pid ${report.pid}) ` +
                        `was force-killed after ${report.waitedMs}ms.`
                    );

                    return;
                }

                this.io.success(`Stopped pid ${report.pid} (${report.waitedMs}ms).`);

                return;

            case "kill-skipped-uncorroborated":
                this.fail(
                    `Restart aborted: the running server (pid ${report.pid}) survived SIGTERM for ` +
                    `${report.waitedMs}ms and its identity could not be corroborated, so SIGKILL was withheld. ` +
                    "Stop it manually first."
                );

            case "still-running":
                this.fail(
                    `Restart aborted: the running server (pid ${report.pid}) survived even SIGKILL — ` +
                    `inspect it manually with 'ps -p ${report.pid}'.`
                );

            case "unsignallable":
                this.fail(
                    `Restart aborted: cannot signal the running server (pid ${report.pid}) — ` +
                    `${this.io.sanitise(report.reason)}. The process may belong to another user.`
                );
        }
    }
}
