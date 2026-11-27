import { describe, expect, test } from "bun:test";

import type { TableOwnerDescription } from "@voltis/modules/Database/Schema/Inspection/Types/TableOwnerDescription";
import { UnusableTableMessage } from "@voltis/modules/Database/Schema/Inspection/UnusableTableMessage";
import { TestTableInspections } from "@voltis/modules/Testing/Internal/Database/TestTableInspections";

/**
 * The refusal a module gives when its table name reaches something it
 * cannot use. A developer acts on it by hand, often with a `drop`, so every
 * name it advises acting on carries the schema the relation is in, and it
 * says why nothing is created when that schema is not the one an install
 * creates in.
 */

const MAIL_HISTORY: TableOwnerDescription = {
    owner: "the mail history",
    installCommand: "bun voltis mail:install-table",
    tableSetting: "mail.history.table",
    dropConsequence: "which loses the rows it holds",
};

describe("UnusableTableMessage — a table of another shape", () =>
{
    test("in the schema an install creates in, it names the table with its schema and the columns it lacks, and advises reshaping it, another table, or dropping it by its schema", () =>
    {
        const message = UnusableTableMessage.compose(TestTableInspections.mismatched("mail_history", ["status", "error"], { schemaName: "app", creationSchema: "app" }), MAIL_HISTORY);

        expect(message).toBe(
            "The mail history cannot use 'app.mail_history', which its table name 'mail_history' reaches on the " +
            "search path: it is not in the shape the mail history needs, since it lacks the columns status, error. " +
            "Nothing was changed. Bring the table back to that shape, which 'bun voltis mail:install-table --print' " +
            "shows, give the mail history another table with the setting mail.history.table, or drop " +
            "'app.mail_history' and run 'bun voltis mail:install-table' again, which loses the rows it holds."
        );
    });

    test("in a schema the search path reaches later, it says why nothing is created, and the table to drop carries that schema, not the creation schema", () =>
    {
        const message = UnusableTableMessage.compose(
            TestTableInspections.mismatched("mail_history", ["status"], { schemaName: "public", placement: "behind-creation-schema", creationSchema: "app" }),
            MAIL_HISTORY
        );

        expect(message).toContain(
            "Nothing was changed. It is in schema 'public', which the search path reaches after 'app', where " +
            "'bun voltis mail:install-table' creates tables, so it creates none: a table created there would be " +
            "reached instead of this one by every statement that names 'mail_history' without a schema."
        );
        expect(message).toContain("or drop 'public.mail_history' and run");
        expect(message).not.toContain("app.mail_history");
    });

    test("in a schema the search path reaches first, such as the session's temporary schema, it says a table an install created would never be reached", () =>
    {
        const message = UnusableTableMessage.compose(
            TestTableInspections.mismatched("mail_history", ["status"], { schemaName: "pg_temp_3", placement: "ahead-of-creation-schema", creationSchema: "app" }),
            MAIL_HISTORY
        );

        expect(message).toContain(
            "It is in schema 'pg_temp_3', which the search path reaches before the schema 'bun voltis " +
            "mail:install-table' creates tables in, so a table it created there would never be reached."
        );
        expect(message).toContain("or drop 'pg_temp_3.mail_history' and run");
    });

    test("a module's own account of the problem replaces the list of missing columns", () =>
    {
        const message = UnusableTableMessage.compose(
            TestTableInspections.mismatched("sessions", []),
            { ...MAIL_HISTORY, owner: "the session" },
            "it is not in the shape the session needs, since its user_id column has the type 'uuid'"
        );

        expect(message).toContain("reaches on the search path: it is not in the shape the session needs, since its user_id column has the type 'uuid'. Nothing was changed.");
        expect(message).not.toContain("lacks the columns");
    });
});

describe("UnusableTableMessage — a relation that is not a table", () =>
{
    test("it names what the relation is, and advises removing or renaming it by its schema, or another table, never dropping a table", () =>
    {
        const message = UnusableTableMessage.compose(TestTableInspections.notATable("mail_history", "materialized view"), MAIL_HISTORY);

        expect(message).toBe(
            "The mail history cannot use 'public.mail_history', which its table name 'mail_history' reaches on the " +
            "search path: it is a materialized view, not a table. Nothing was changed. Remove or rename the " +
            "materialized view 'public.mail_history', or give the mail history another table with the setting " +
            "mail.history.table."
        );
    });

    test("in a schema the search path reaches later, it says why nothing is created", () =>
    {
        const message = UnusableTableMessage.compose(
            TestTableInspections.notATable("mail_history", "view", { schemaName: "public", placement: "behind-creation-schema", creationSchema: "app" }),
            MAIL_HISTORY
        );

        expect(message).toContain("It is in schema 'public', which the search path reaches after 'app'");
        expect(message).toContain("Remove or rename the view 'public.mail_history'");
    });
});

describe("UnusableTableMessage — the module's name", () =>
{
    test("opens the message with a capital letter, whatever case the description gives", () =>
    {
        const message = UnusableTableMessage.compose(
            TestTableInspections.mismatched("jobs", ["queue"]),
            { ...MAIL_HISTORY, owner: "queue connection 'database'" }
        );

        expect(message.startsWith("Queue connection 'database' cannot use 'public.jobs'")).toBe(true);
        expect(message).toContain("give queue connection 'database' another table");
    });
});
