// Composed over `console-app` as `modules/Transfers/Interface/Commands/SendTransferCommand.ts`.
import { Command, CommandValidation, defineSignature } from "@voltis/modules/Console/main";
import { v } from "@voltis/modules/Validation/Helpers/v";
import { TransferBudget } from "../../Application/Services/TransferBudget";

// Declared before the commands so their static initialisers can reference
// it by identity; the frameless command reuses it.
export class SendTransferValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            amount: v.number().required().integer().rule("withinDailyLimit", { limit: 500 }),
        });
    }
}

// Constructed with the invocation's TransferBudget; its declared
// validation then runs the withinDailyLimit rule, which records the
// amount on the budget it was given. The handler prints how many checks
// ITS budget holds: 1 when the rule received the same instance.
export class SendTransferCommand extends Command
{
    public static readonly signature = defineSignature("transfers:send")
        .argument("amount", { description: "The amount to send" });

    public static readonly description = "Send one transfer within the daily limit.";

    public static override readonly validation = SendTransferValidation;

    public constructor(private readonly budget: TransferBudget)
    {
        super();
    }

    public async handle(): Promise<number>
    {
        this.io.line(`checks on the command's budget: ${this.budget.checksRecorded()}`);

        return Command.SUCCESS;
    }
}
