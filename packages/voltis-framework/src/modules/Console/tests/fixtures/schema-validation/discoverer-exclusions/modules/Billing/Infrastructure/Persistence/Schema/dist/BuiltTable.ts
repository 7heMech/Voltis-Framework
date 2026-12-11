import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// Under a `dist/` directory: excluded by the directory segment.
export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
});
