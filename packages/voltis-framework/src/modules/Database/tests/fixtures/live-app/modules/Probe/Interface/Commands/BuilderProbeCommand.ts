import { Command, defineSignature } from "@voltis/modules/Console/main";
import { db } from "@voltis/modules/Database/main";
import { notes } from "../Schema/notes";

// The console channel's builder entry point: the same query surface
// the routes use, dispatched in-process so a test can assert that a
// command's statements carry the command's own annotation.
export class BuilderProbeCommand extends Command
{
    public static readonly signature = defineSignature("db:builder-probe");

    public static readonly description = "Count the probe notes through the query builder.";

    public async handle(): Promise<number>
    {
        const total = await db().from(notes).count();

        this.io.line(`DB_BUILDER_PROBE_OK:${String(total)}`);

        return Command.SUCCESS;
    }
}
