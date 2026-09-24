import { idPrimaryKey, integer, table, text } from "@voltis/modules/Database/main";
import { planType } from "../../../../../shared/Infrastructure/Persistence/Schema/PlanType";
import { teams } from "../../../../../shared/Infrastructure/Persistence/Schema/TeamsTable";

// The foreign key targets the shared declaration's own column object,
// so the validator resolves it by identity rather than by name.
export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
    plan: planType,
    teamId: integer("team_id").references(() => teams.id),
});
