import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
});
