// Composed over `live-app` as `modules/Wiki/Application/Queries/ShowPage/ShowPageHandler.ts`.
import { Handler } from "../../../../../shared/Application/Handlers/Handler";
import type { WikiPageRepositoryInterface } from "../../Contracts/WikiPageRepositoryInterface";
import type { WikiPageView } from "../../DTOs/WikiPageView";
import { RecentPages } from "../../Services/RecentPages";
import type { ShowPageQuery } from "./ShowPageQuery";

// Shows a page with the version its editor submits their edit against,
// and keeps it among the pages viewed most recently.
export class ShowPageHandler extends Handler
{
    public constructor(
        private readonly pages: WikiPageRepositoryInterface,
        private readonly recentPages: RecentPages,
    )
    {
        super();
    }

    public async handle(query: ShowPageQuery): Promise<WikiPageView>
    {
        const page = await this.pages.findOrFail(query.pageId);

        this.recentPages.remember(page);

        return {
            id: page.getId(),
            slug: page.getSlug(),
            body: page.getBody(),
            version: this.pages.versionOf(page),
        };
    }
}
