import { idPrimaryKey, integer, table, text } from "@voltis/modules/Database/main";

// An inline twin of `teams`: its column object belongs to no scanned
// table, and two scanned tables answer to the name.
const teams = table("teams", {
    id: idPrimaryKey(),
});

export const posts = table("posts", {
    id: idPrimaryKey(),
    teamId: integer("team_id").references(() => teams.id),
    title: text(),
});
