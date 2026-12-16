// Composed over `live-app` as `modules/Wiki/Interface/Commands/WritePageUnscopedCommand.ts`.
import { Command, defineSignature, Input } from "#voltis/modules/Console/main";
import { WritePageAction } from "../../Application/Actions/WritePage/WritePageAction";
import { WritePageHandler } from "../../Application/Actions/WritePage/WritePageHandler";

// Writes a page with no request scope: it declares runsInRequestScope =
// false, so it runs outside any frame even when a route calls it
// in-process, and the unit of work refuses its staging.
export class WritePageUnscopedCommand extends Command
{
    public static readonly signature = defineSignature("wiki:write-unscoped")
        .argument("slug", { description: "The new page's slug" })
        .argument("body", { description: "The new page's body" });

    public static readonly description = "Write a wiki page outside any request scope.";

    public static override readonly runsInRequestScope: boolean = false;

    public constructor(private readonly writePage: WritePageHandler)
    {
        super();
    }

    public async handle(input: Input<typeof WritePageUnscopedCommand.signature>): Promise<number>
    {
        await this.writePage.handle(new WritePageAction(input.argument("slug"), input.argument("body")));

        return Command.SUCCESS;
    }
}
