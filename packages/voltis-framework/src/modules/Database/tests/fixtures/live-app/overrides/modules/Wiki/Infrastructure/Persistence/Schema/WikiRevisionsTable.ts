// Composed over `live-app` as `modules/Wiki/Infrastructure/Persistence/Schema/WikiRevisionsTable.ts`.
import { idPrimaryKey, integer, table, text, timestamps } from "#voltis/modules/Database/main";

// The wiki's revision log: one row for each change a request asked for,
// which the controller stages through its table repository. Its key, its
// version and its times are the database's and the commit's to give. The
// dispatching test owns creating the table.
export const wikiRevisions = table("voltis_live_orm_wiki_revisions", {
    id: idPrimaryKey(),
    slug: text(),
    note: text(),
    version: integer().default(1),
    ...timestamps(),
}, { timestamps: true, versionColumn: "version" });
