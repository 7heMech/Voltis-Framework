import { integer, serial, table, text } from "@voltis/modules/Database/main";

// The one declared table the builder routes and the builder command
// share. The dispatching test owns creating and seeding it — a fixture
// declares shape, never rows.
export const notes = table("voltis_live_qb_app_notes", {
    id: serial().primaryKey(),
    body: text(),
    position: integer(),
});
