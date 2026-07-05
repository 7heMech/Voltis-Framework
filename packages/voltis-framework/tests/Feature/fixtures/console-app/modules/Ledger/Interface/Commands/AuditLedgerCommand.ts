import { Command, CommandValidation, defineSignature, Input } from "@voltis/modules/Console/main";
import { v } from "@voltis/modules/Validation/Helpers/v";

// Declared before the command so the command's static initialiser can
// reference it by identity.
export class AuditLedgerValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            year: v.number().required().integer().min(2000),
        });
    }
}

// The validation-path command for the console feature tests: its declared
// `static validation` runs BEFORE handle(), so a failing year must exit 2
// (INVALID) without `audited …` ever reaching stdout.
export class AuditLedgerCommand extends Command
{
    public static readonly signature = defineSignature("ledger:audit")
        .argument("year", { description: "The audit year (2000 or later)" });

    public static readonly description = "Audit the ledger for one year.";

    public static override readonly validation = AuditLedgerValidation;

    public async handle(input: Input<typeof AuditLedgerCommand.signature>): Promise<number>
    {
        this.io.line(`audited ${input.argument("year")}`);

        return Command.SUCCESS;
    }
}
