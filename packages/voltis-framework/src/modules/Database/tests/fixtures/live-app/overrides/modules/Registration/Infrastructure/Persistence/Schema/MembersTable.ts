// Composed over `live-app` as `modules/Registration/Infrastructure/Persistence/Schema/MembersTable.ts`.
import { foreignId, idPrimaryKey, table, text } from "#voltis/modules/Database/main";
import { teams } from "./TeamsTable";

// The registered members — the table `unique()` checks. The email
// carries a unique constraint too: the rule is only a pre-check, and
// the constraint is what stops a duplicate insert. The dispatching
// test owns creating and seeding the table.
export const members = table("voltis_live_validation_app_members", {
    id: idPrimaryKey(),
    email: text().unique(),
    teamId: foreignId(() => teams.id),
});
