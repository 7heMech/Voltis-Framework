// Composed over `console-app` as `modules/Transfers/Interface/Commands/SendTransferFramelessCommand.ts`.
import { Command, defineSignature } from "#voltis/modules/Console/main";
import { TransferBudget } from "../../Application/Services/TransferBudget";
import { SendTransferValidation } from "./SendTransferCommand";

// The same transfer with the request scope opted out: no invocation store
// exists, so the command and the rule are each built a TransferBudget of
// their own, and the command's budget sees none of the rule's checks.
export class SendTransferFramelessCommand extends Command
{
    public static readonly signature = defineSignature("transfers:send-frameless")
        .argument("amount", { description: "The amount to send" });

    public static readonly description = "Send one transfer outside any request scope.";

    public static override readonly runsInRequestScope: boolean = false;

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
