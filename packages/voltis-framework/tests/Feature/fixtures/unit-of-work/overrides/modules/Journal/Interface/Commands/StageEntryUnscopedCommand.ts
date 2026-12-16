// Composed over `minimal-app` as `modules/Journal/Interface/Commands/StageEntryUnscopedCommand.ts`.
import { Command, defineSignature } from "#voltis/modules/Console/main";
import { JournalEntryRepository } from "../../Infrastructure/Persistence/JournalEntryRepository";

// Stages a journal entry with no request scope: it declares
// runsInRequestScope = false, so it runs outside any frame and the unit
// of work refuses its staging.
export class StageEntryUnscopedCommand extends Command
{
    public static readonly signature = defineSignature("journal:stage-unscoped");

    public static readonly description = "Stage a journal entry outside any request scope.";

    public static override readonly runsInRequestScope: boolean = false;

    public constructor(private readonly entries: JournalEntryRepository)
    {
        super();
    }

    public handle(): number
    {
        this.entries.stage(this.entries.make({ title: "Staged outside any scope" }));

        return Command.SUCCESS;
    }
}
