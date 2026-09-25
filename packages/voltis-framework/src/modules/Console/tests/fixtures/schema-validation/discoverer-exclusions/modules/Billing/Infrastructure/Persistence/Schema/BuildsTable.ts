import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// A look-alike: `build` in the file name, not a directory segment —
// kept.
export const builds = table("builds", {
    id: idPrimaryKey(),
    version: text(),
});
