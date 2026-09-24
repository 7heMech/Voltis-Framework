import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// `slug` is neither the primary key nor unique, so nothing may
// reference it.
export const teams = table("teams", {
    id: idPrimaryKey(),
    slug: text(),
});
