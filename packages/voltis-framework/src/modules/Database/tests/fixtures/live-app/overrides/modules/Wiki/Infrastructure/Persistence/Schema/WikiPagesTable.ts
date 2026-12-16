// Composed over `live-app` as `modules/Wiki/Infrastructure/Persistence/Schema/WikiPagesTable.ts`.
import { idPrimaryKey, integer, table, text } from "#voltis/modules/Database/main";

// The wiki's pages: a slug names each page once, and the version moves
// on with every save, from the 1 the column's default gives a new page.
// The dispatching test owns creating the table.
export const wikiPages = table("voltis_live_orm_wiki_pages", {
    id: idPrimaryKey(),
    slug: text().unique(),
    body: text(),
    version: integer().default(1),
}, { versionColumn: "version" });
