import { idPrimaryKey, integer, table, text } from "@voltis/modules/Database/main";
import { teams } from "../../../../../shared/Infrastructure/Persistence/Schema/TeamsTable";

export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
    teamId: integer("team_id").references(() => teams.slug),
});
