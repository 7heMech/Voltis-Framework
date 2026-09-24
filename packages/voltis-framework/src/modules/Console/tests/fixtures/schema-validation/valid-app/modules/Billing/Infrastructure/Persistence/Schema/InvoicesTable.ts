import { idPrimaryKey, integer, numeric, table } from "@voltis/modules/Database/main";
import { users } from "../../../../Accounts/Infrastructure/Persistence/Schema/UsersTable";

// One module owns a table and the others import its declaration —
// the shape a cross-module foreign key takes.
export const invoices = table("invoices", {
    id: idPrimaryKey(),
    userId: integer("user_id").references(() => users.id),
    total: numeric(12, 2),
});
