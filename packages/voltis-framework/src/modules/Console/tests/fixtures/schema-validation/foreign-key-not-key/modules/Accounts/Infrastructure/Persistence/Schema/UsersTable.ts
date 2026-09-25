import { foreignId, idPrimaryKey, table, text } from "@voltis/modules/Database/main";
import { teams } from "../../../../../shared/Infrastructure/Persistence/Schema/TeamsTable";

// The column's type matches the column it points at, so the one
// mistake here is the target: `legacyId` is not a key of `teams`.
export const users = table("users", {
    id: idPrimaryKey(),
    email: text().unique(),
    teamId: foreignId(() => teams.legacyId),
});
