// Composed over `live-app` as `modules/Wiki/Infrastructure/Persistence/WikiPageRepository.ts`.
import type { InferInsert, InferRow } from "#voltis/modules/Database/main";

import { AggregateRepository } from "../../../../shared/Infrastructure/Persistence/AggregateRepository";
import type { WikiPageRepositoryInterface } from "../../Application/Contracts/WikiPageRepositoryInterface";
import { WikiPage } from "../../Domain/Entities/WikiPage";
import { wikiPages } from "./Schema/WikiPagesTable";

// The wiki's pages as aggregate roots. The commit moves the version on
// with every save, under the table's versionColumn option, so the page
// never models it.
export class WikiPageRepository extends AggregateRepository<typeof wikiPages, WikiPage> implements WikiPageRepositoryInterface
{
    protected readonly table = wikiPages;

    protected toDomain(row: InferRow<typeof wikiPages>): WikiPage
    {
        return WikiPage.reconstitute(row.id, row.slug, row.body);
    }

    protected toRow(page: WikiPage): InferInsert<typeof wikiPages>
    {
        return { slug: page.getSlug(), body: page.getBody() };
    }
}
