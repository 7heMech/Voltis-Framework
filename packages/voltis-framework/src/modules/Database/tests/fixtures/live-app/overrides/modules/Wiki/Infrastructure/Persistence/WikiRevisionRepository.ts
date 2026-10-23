// Composed over `live-app` as `modules/Wiki/Infrastructure/Persistence/WikiRevisionRepository.ts`.
import { TableRepository } from "../../../../shared/Infrastructure/Persistence/TableRepository";
import { wikiRevisions } from "./Schema/WikiRevisionsTable";

// The revision log's rows, which the controller stages and commits itself.
export class WikiRevisionRepository extends TableRepository<typeof wikiRevisions>
{
    protected readonly table = wikiRevisions;
}
