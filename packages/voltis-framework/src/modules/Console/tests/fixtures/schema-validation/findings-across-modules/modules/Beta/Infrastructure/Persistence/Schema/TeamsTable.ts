import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// The duplicate of Alpha's `teams`: a validator finding, sorted by
// module beside the loader's finding from Zeta.
export const teams = table("teams", {
    id: idPrimaryKey(),
    name: text(),
});
