import { Command, defineSignature } from "#voltis/modules/Console/main";

// The error-path command for the console feature tests: handle() throws a
// plain Error, so the framework's DefaultConsoleExceptionHandler floor must
// render it and produce exit 1.
export class CrashLedgerCommand extends Command
{
    public static readonly signature = defineSignature("ledger:crash");

    public static readonly description = "Throw a plain Error from handle().";

    public async handle(): Promise<number>
    {
        throw new Error("the ledger store is corrupted");
    }
}
