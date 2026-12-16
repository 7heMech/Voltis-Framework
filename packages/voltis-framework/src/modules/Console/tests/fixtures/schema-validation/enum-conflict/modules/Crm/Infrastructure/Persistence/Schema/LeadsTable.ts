import { enumType, idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// A second `plan` enum type with a different value list, registered
// only through the column — its site is `leads.plan`, not an export.
export const leads = table("leads", {
    id: idPrimaryKey(),
    company: text(),
    plan: enumType("plan", ["free", "pro", "enterprise"]),
});
