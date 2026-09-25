import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// The valid sibling: one failed import never abandons the run.
export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
});
