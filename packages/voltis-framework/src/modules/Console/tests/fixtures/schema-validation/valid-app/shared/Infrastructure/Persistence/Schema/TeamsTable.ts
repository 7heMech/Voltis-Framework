import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

export const teams = table("teams", {
    id: idPrimaryKey(),
    slug: text().unique(),
});
