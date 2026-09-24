import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// One definition under two export names: the alias is a second site
// of the same table, and only the Crm twin is a second declaration.
export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
});

export { users as legacyUsers };
