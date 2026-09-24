import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// An inline draft of `teams` that declares a `slug` the scanned
// `teams` does not: the reference resolves by name to the Crm table,
// which has no such column.
const teamsDraft = table("teams", {
    id: idPrimaryKey(),
    slug: text(),
});

export const posts = table("posts", {
    id: idPrimaryKey(),
    teamSlug: text("team_slug").references(() => teamsDraft.slug),
    title: text(),
});
