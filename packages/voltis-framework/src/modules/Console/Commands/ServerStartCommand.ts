import type { Input } from "#voltis/modules/Console/Input/Input";
import { DetachedServerLauncher } from "#voltis/modules/Console/ServerControl/DetachedServerLauncher";
import { LaunchReportRenderer } from "#voltis/modules/Console/ServerControl/LaunchReportRenderer";
import { DetachedControlCommand } from "#voltis/modules/Console/ServerControl/DetachedControlCommand";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";

/**
 * Implements `voltis server:start` — spawn the app entry as a detached
 * background child, confirm it is genuinely serving (its own status
 * record plus a live HTTP probe), and return the terminal.
 *
 * Bootless tier: the command must work without booting the app —
 * booting here would trip the very single-instance guard the detached
 * child is about to arm. All-or-nothing: exit 0 means a serving
 * instance; any boot failure is printed loud in THIS terminal and
 * leaves nothing running.
 */
export class ServerStartCommand extends DetachedControlCommand
{
    public static override readonly displayName: string = "ServerStartCommand";

    public static readonly signature = defineSignature("server:start")
        .option("entry", { description: "Entry file to run, relative to the app root (default: main.ts)." })
        .flag("dist", { description: "Run the compiled bundle at dist/main.compiled.js instead of main.ts." });

    public static readonly description = "Start the HTTP server as a detached background process.";

    public async handle(input: Input<typeof ServerStartCommand.signature>): Promise<number>
    {
        await this.assertVoltisAppRoot();

        const distRequested = input.option("dist");
        const entry = this.resolveEntry(input.option("entry") ?? null, distRequested);

        this.io.info(`Starting detached server from '${this.io.sanitise(entry.relativePath)}'...`);

        const launchReport = await new DetachedServerLauncher({ basePath: this.context.basePath })
            .launch({ entry: entry });

        return new LaunchReportRenderer(this.io).render(launchReport, { distRequested: distRequested });
    }
}
