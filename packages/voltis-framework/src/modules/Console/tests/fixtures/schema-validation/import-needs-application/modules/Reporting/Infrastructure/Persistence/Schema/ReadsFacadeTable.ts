import { db, idPrimaryKey, table, text } from "#voltis/modules/Database/main";

// A module-scope facade read: `db()` resolves the manager from its
// global slot, which nothing binds in a bootless run.
export const reportingConnection = db("reporting");

export const summaries = table("summaries", {
    id: idPrimaryKey(),
    title: text(),
});
