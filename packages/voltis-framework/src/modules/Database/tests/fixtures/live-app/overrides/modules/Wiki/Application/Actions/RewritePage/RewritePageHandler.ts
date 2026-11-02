// Composed over `live-app` as `modules/Wiki/Application/Actions/RewritePage/RewritePageHandler.ts`.
import { Handler } from "../../../../../shared/Application/Handlers/Handler";
import type { WikiPageRepositoryInterface } from "../../Contracts/WikiPageRepositoryInterface";
import type { RewritePageAction } from "./RewritePageAction";

// Rewrites a page from the version its editor saw, refused before any
// SQL once someone has saved it since, and hands back the version the
// save moved it to.
export class RewritePageHandler extends Handler
{
    public constructor(private readonly pages: WikiPageRepositoryInterface)
    {
        super();
    }

    public async handle(action: RewritePageAction): Promise<string>
    {
        const page = await this.pages.findOrFail(action.pageId);

        this.pages.expectVersion(page, action.expectedVersion);
        page.rewrite(action.body);
        this.pages.stage(page);
        await this.commit();

        return this.pages.versionOf(page);
    }
}
