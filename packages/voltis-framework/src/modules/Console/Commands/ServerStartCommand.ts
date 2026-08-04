import { Command } from "@voltis/modules/Console/Command";
import { TargetPathResolver } from "@voltis/modules/Console/Generators/TargetPathResolver";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { DetachedServerLauncher } from "@voltis/modules/Console/ServerControl/DetachedServerLauncher";
import { EntryResolver } from "@voltis/modules/Console/ServerControl/EntryResolver";
import { LaunchReportRenderer } from "@voltis/modules/Console/ServerControl/LaunchReportRenderer";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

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
export class ServerStartCommand extends Command
{
    public static override readonly displayName: string = "ServerStartCommand";

    public static readonly signature = defineSignature("server:start")
        .option("entry", { description: "Entry file to run, relative to the app root (default: main.ts)." })
        .flag("dist", { description: "Run the compiled bundle at dist/main.compiled.js instead of main.ts." });

    public static readonly description = "Start the HTTP server as a detached background process.";

    public async handle(input: Input<typeof ServerStartCommand.signature>): Promise<number>
    {
        await new TargetPathResolver(this.context.basePath).assertVoltisAppRoot();

        const explicitEntryPath = input.option("entry") ?? null;
        const distRequested = input.option("dist");

        if (explicitEntryPath !== null && distRequested === true)
        {
            this.fail("Pass either --entry or --dist, not both.", Command.INVALID);
        }

        const entry = new EntryResolver().resolve(this.context.basePath, explicitEntryPath, distRequested);

        this.io.info(`Starting detached server from '${this.io.sanitise(entry.relativePath)}'...`);

        const launchReport = await new DetachedServerLauncher({ basePath: this.context.basePath })
            .launch({ entry: entry });

        return new LaunchReportRenderer(this.io).render(launchReport, { distRequested: distRequested });
    }
}
