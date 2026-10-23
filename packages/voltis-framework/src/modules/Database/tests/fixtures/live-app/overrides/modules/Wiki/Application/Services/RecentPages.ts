// Composed over `live-app` as `modules/Wiki/Application/Services/RecentPages.ts`.
import { Service } from "../../../../shared/Application/Services/Service";
import type { WikiPage } from "../../Domain/Entities/WikiPage";
import type { WikiPageRepositoryInterface } from "../Contracts/WikiPageRepositoryInterface";

// The pages viewed most recently, kept across requests: the module
// registers it as a singleton, so it holds the very objects an earlier
// request's unit of work loaded. Rewriting one stages an object another
// request's unit of work tracks, the mistake the unit of work refuses.
export class RecentPages extends Service
{
    private readonly viewedPages: WikiPage[] = [];

    public constructor(private readonly pages: WikiPageRepositoryInterface)
    {
        super();
    }

    public remember(page: WikiPage): void
    {
        this.viewedPages.push(page);
    }

    public async rewriteLatest(body: string): Promise<void>
    {
        const latestPage = this.viewedPages.at(-1);

        if (latestPage === undefined)
        {
            throw new Error("No page has been viewed, so there is none to rewrite.");
        }

        latestPage.rewrite(body);
        this.pages.stage(latestPage);
        await this.commit();
    }
}
