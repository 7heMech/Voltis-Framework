import { Command, defineSignature } from "#voltis/modules/Console/main";
import { db } from "#voltis/modules/Database/main";

// The one-shot database command the channel tests dispatch — spawned
// as `bun main.ts db:probe` for the natural-exit close story, and
// called in-process from the probe route. The scalar's value is echoed
// as a stable marker line so a spawning test can assert the query
// genuinely ran, not just that some exit code came back.
export class DatabaseProbeCommand extends Command
{
    public static readonly signature = defineSignature("db:probe");

    public static readonly description = "Round-trip one scalar query against the configured database.";

    public async handle(): Promise<number>
    {
        const probeValue = await db().scalar("select 41 + 1");

        this.io.line(`DB_PROBE_OK:${String(probeValue)}`);

        return Command.SUCCESS;
    }
}
