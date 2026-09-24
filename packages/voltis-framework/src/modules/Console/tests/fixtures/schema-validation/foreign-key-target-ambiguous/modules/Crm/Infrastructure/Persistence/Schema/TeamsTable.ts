import { idPrimaryKey, table, text } from "@voltis/modules/Database/main";

// Schema-qualified, so its identity is `crm.teams`: a different table
// from the Billing `teams`, never a duplicate of it — but a second
// candidate for a reference resolved by bare name.
export const teams = table("teams", {
    id: idPrimaryKey(),
    region: text(),
}, { schema: "crm" });
