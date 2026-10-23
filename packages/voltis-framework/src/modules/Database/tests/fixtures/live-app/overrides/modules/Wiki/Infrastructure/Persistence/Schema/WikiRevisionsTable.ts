// Composed over `live-app` as `modules/Wiki/Infrastructure/Persistence/Schema/WikiRevisionsTable.ts`.
import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// The wiki's revision log: one row for each change a request asked for,
// which the controller stages through its table repository. The
// dispatching test owns creating the table.
export const wikiRevisions = table("voltis_live_orm_wiki_revisions", {
    id: idPrimaryKey(),
    slug: text(),
    note: text(),
});
