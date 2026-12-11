import { bigint, foreignKey, idPrimaryKey, table } from "#voltis/modules/Database/main";
import { teams } from "./TeamsTable";
import { users } from "./UsersTable";

// A composite key whose two referenced columns belong to two
// different tables — one foreign key references one table.
export const twoTables = table("two_tables", {
    id: idPrimaryKey(),
    userId: bigint().asNumber(),
    teamId: bigint().asNumber(),
}, {
    foreignKeys: (twoTables) => [
        foreignKey(twoTables.userId, twoTables.teamId).references(() => [users.id, teams.id]),
    ],
});
