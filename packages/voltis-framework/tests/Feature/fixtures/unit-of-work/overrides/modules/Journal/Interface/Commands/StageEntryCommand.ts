// Composed over `minimal-app` as `modules/Journal/Interface/Commands/StageEntryCommand.ts`.
import { Command, defineSignature, Input } from "@voltis/modules/Console/main";
import { JournalEntryRepository } from "../../Infrastructure/Persistence/JournalEntryRepository";
import { ScopeEndWitness } from "../../Infrastructure/Services/ScopeEndWitness";

// Stages a journal entry and never commits it, then throws or returns
// the exit code asked for, for the unit of work's report at the
// command's end to judge.
export class StageEntryCommand extends Command
{
    public static readonly signature = defineSignature("journal:stage")
        .argument("key", { description: "The name the witness record of this run carries" })
        .flag("throw", { description: "Throw after staging the entry" })
        .option("exit-code", { description: "The exit code to return after staging the entry", default: "0" });

    public static readonly description = "Stage a journal entry without committing it.";

    public constructor(private readonly entries: JournalEntryRepository)
    {
        super();
    }

    public handle(input: Input<typeof StageEntryCommand.signature>): number
    {
        this.entries.stage(this.entries.make({ title: "Staged by a command" }));
        ScopeEndWitness.watch(input.argument("key"));

        if (input.option("throw"))
        {
            throw new Error("The journal command failed after staging its entry.");
        }

        return Number(input.option("exit-code"));
    }
}
