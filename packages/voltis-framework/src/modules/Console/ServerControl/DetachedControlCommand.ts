import { Command } from "@voltis/modules/Console/Command";
import { TargetPathResolver } from "@voltis/modules/Console/Generators/TargetPathResolver";
import { EntryResolver } from "@voltis/modules/Console/ServerControl/EntryResolver";
import type { ResolvedEntry } from "@voltis/modules/Console/ServerControl/EntryResolver";

/**
 * Shared base for the commands that manage a detached process from the
 * app root, `server:*` and the queue's `queue:start`, `queue:stop`,
 * `queue:restart` and `queue:status`: the app-root assertion and the
 * input validation they all need live here once. Purely an
 * implementation-sharing base: it declares no signature and is never
 * registered; each concrete command still owns its own CLI surface.
 */
export abstract class DetachedControlCommand extends Command
{
    public static override readonly displayName: string = "DetachedControlCommand";

    /** Every one of these commands operates on the app in the current directory — fail loud anywhere else. */
    protected async assertVoltisAppRoot(): Promise<void>
    {
        await new TargetPathResolver(this.context.basePath).assertVoltisAppRoot();
    }

    /**
     * Resolve which entry file to spawn from the shared `--entry` /
     * `--dist` pair. Passing both is contradictory input and fails as
     * invalid before anything is spawned.
     */
    protected resolveEntry(explicitEntryPath: string | null, distRequested: boolean): ResolvedEntry
    {
        if (explicitEntryPath !== null && distRequested === true)
        {
            this.fail("Pass either --entry or --dist, not both.", Command.INVALID);
        }

        return new EntryResolver().resolve(this.context.basePath, explicitEntryPath, distRequested);
    }

    /**
     * Parse the shared `--timeout` option. Absent stays `undefined` —
     * the stop engine then derives its default from the stopping
     * process's own recorded budget; anything that is not a positive safe
     * integer of milliseconds fails as invalid input.
     */
    protected parseTimeoutOption(rawTimeout: string | undefined): number | undefined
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
