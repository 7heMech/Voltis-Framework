import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// A second `table("users", …)` call — the duplicate the validator
// reports; the Billing module owns the table and Crm should import it.
export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
    company: text().nullable(),
});
