// Composed over `queue-live-app` as `modules/AuthProbe/Infrastructure/Persistence/Schema/UsersTable.ts`.
import { userColumns } from "#voltis/modules/Auth/Schema/Helpers/userColumns";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { timestamps } from "#voltis/modules/Database/Schema/Helpers/timestamps";

// The users table declared in a schema of its own, `accounts`, for the
// case that `auth:install-tables` refuses it: its statements name each
// table without a schema, so they could not create this one where its
// declaration places it.
export const users = table("users", {
    ...userColumns(),
    firstName: text(),
    lastName: text().nullable(),
    ...timestamps(),
}, { timestamps: true, schema: "accounts" });
