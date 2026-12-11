// Composed over `live-app` as `modules/Wiki/Interface/Commands/WritePageCommand.ts`.
import { Command, defineSignature, Input } from "#voltis/modules/Console/main";
import { db } from "#voltis/modules/Database/main";
import { WritePageAction } from "../../Application/Actions/WritePage/WritePageAction";
import { WritePageHandler } from "../../Application/Actions/WritePage/WritePageHandler";
import { wikiPages } from "../../Infrastructure/Persistence/Schema/WikiPagesTable";

// Writes a page, from the command line or from a route in-process. Its
// check that no page has the slug yet is a plain read, so it runs on the
// read side unless the request has written, when it reads the request's
// own writes on the write side.
export class WritePageCommand extends Command
{
    public static readonly signature = defineSignature("wiki:write")
        .argument("slug", { description: "The new page's slug" })
        .argument("body", { description: "The new page's body" });

    public static readonly description = "Write a wiki page.";

    public constructor(private readonly writePage: WritePageHandler)
    {
        super();
    }

    public async handle(input: Input<typeof WritePageCommand.signature>): Promise<number>
    {
        const slug = input.argument("slug");

        if (await db().from(wikiPages).where(wikiPages.slug.eq(slug)).exists())
        {
            this.fail(`A page named '${this.io.sanitise(slug)}' already exists.`);
        }

        await this.writePage.handle(new WritePageAction(slug, input.argument("body")));

        return Command.SUCCESS;
    }
}
