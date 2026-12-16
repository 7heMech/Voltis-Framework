// Composed over `live-app` as `modules/Registration/Infrastructure/Persistence/Schema/TeamsTable.ts`.
import { idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// The team a registering member joins — the table `exists()` checks.
// The dispatching test owns creating and seeding it: a fixture
// declares shape, never rows.
export const teams = table("voltis_live_validation_app_teams", {
    id: idPrimaryKey(),
    name: text(),
});
