import { Command, defineSignature, Input } from "#voltis/modules/Console/main";
import { LedgerJournal } from "../../Application/Services/LedgerJournal";

// The happy-path command for the console feature tests: one required
// argument, one flag, and a constructor-injected module service. The
// DI-computed receipt is echoed to stdout so tests can pin that the REAL
// LedgerJournal was resolved and ran — not just that some exit code came back.
export class RecordEntryCommand extends Command
{
    public static readonly signature = defineSignature("ledger:record")
        .argument("amount", { description: "The amount to record" })
        .flag("dry-run", { description: "Preview the entry without persisting it" });

    public static readonly description = "Record one ledger entry.";

    public constructor(private readonly journal: LedgerJournal)
    {
        super();
    }

    public async handle(input: Input<typeof RecordEntryCommand.signature>): Promise<number>
    {
        const receipt = this.journal.record(input.argument("amount"));

        if (input.option("dry-run"))
        {
            this.io.comment("Dry run — nothing persisted.");
        }

        this.io.line(`recorded ${receipt}`);

        return Command.SUCCESS;
    }
}
