// Composed over `live-app` as `modules/Ledger/Interface/Commands/OpenAccountCommand.ts`.
import { Command, defineSignature, Input } from "#voltis/modules/Console/main";

import { AccountBook } from "../../Application/Services/AccountBook";

// Opens an account from the console, in the command's own request scope.
export class OpenAccountCommand extends Command
{
    public static readonly signature = defineSignature("ledger:open")
        .argument("owner", { description: "The new account's owner" });

    public static readonly description = "Open a ledger account.";

    public constructor(private readonly book: AccountBook)
    {
        super();
    }

    public async handle(input: Input<typeof OpenAccountCommand.signature>): Promise<number>
    {
        await this.book.open(input.argument("owner"));

        return Command.SUCCESS;
    }
}
