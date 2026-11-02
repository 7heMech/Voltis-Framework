// Composed over `live-app` as `modules/Wiki/Application/Actions/WritePage/WritePageHandler.ts`.
import { Handler } from "../../../../../shared/Application/Handlers/Handler";
import { WikiPage } from "../../../Domain/Entities/WikiPage";
import type { WikiPageRepositoryInterface } from "../../Contracts/WikiPageRepositoryInterface";
import type { WritePageAction } from "./WritePageAction";

// Writes a new page and hands back the id its INSERT returned.
export class WritePageHandler extends Handler
{
    public constructor(private readonly pages: WikiPageRepositoryInterface)
    {
        super();
    }

    public async handle(action: WritePageAction): Promise<number>
    {
        const page = WikiPage.create(action.slug, action.body);

        this.pages.stage(page);
        await this.commit();

        return page.getId();
    }
}
