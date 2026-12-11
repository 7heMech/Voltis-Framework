import { describe, expect, test } from "bun:test";

import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";

/**
 * How a table repository's new row takes the row its INSERT returned:
 * the key and the columns the database filled, but never at the cost of
 * a change made to the row while its commit ran — the snapshot is the
 * row as stored, so the next commit writes that change.
 */

const notes = table("notes", {
    id: serial().primaryKey(),
    body: text(),
    status: text().default("draft"),
});

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    public stagingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

const binding = new NoteRepository().stagingBinding();

describe("TableRepository: applying an INSERT's returned row", () => {
    test("a row unchanged since its INSERT was planned takes the key and the defaults the database filled", () => {
        const note: Record<string, unknown> = { body: "first version" };

        const appliedRow = binding.applyInsertedRow(
            note,
            { id: 7, body: "first version", status: "draft" },
            { body: "first version" }
        );

        expect(note).toEqual({ id: 7, body: "first version", status: "draft" });
        expect(appliedRow.storedWriteShape).toEqual({ id: 7, body: "first version", status: "draft" });
    });

    test("a column changed while the commit ran keeps the change, and the snapshot holds the stored value so the next commit writes it", () => {
        const note: Record<string, unknown> = { body: "first version" };

        // Edited after the INSERT was planned with the first version.
        note["body"] = "edited during the commit";

        const appliedRow = binding.applyInsertedRow(
            note,
            { id: 7, body: "first version", status: "draft" },
            { body: "first version" }
        );

        // Regression: every returned column was copied onto the row, so
        // the edit was overwritten by the value the INSERT had stored and
        // the snapshot matched it — the next commit wrote nothing.
        expect(note).toEqual({ id: 7, body: "edited during the commit", status: "draft" });
        expect(appliedRow.storedWriteShape["body"]).toBe("first version");
    });

    test("a column the INSERT did not send but the row set while the commit ran keeps the row's value", () => {
        const note: Record<string, unknown> = { body: "first version" };

        note["status"] = "published";

        const appliedRow = binding.applyInsertedRow(
            note,
            { id: 7, body: "first version", status: "draft" },
            { body: "first version" }
        );

        expect(note["status"]).toBe("published");
        expect(appliedRow.storedWriteShape["status"]).toBe("draft");
    });

    test("the undo puts back exactly what was taken: the database-filled columns go, the kept change stays", () => {
        const note: Record<string, unknown> = { body: "first version" };

        note["body"] = "edited during the commit";

        const appliedRow = binding.applyInsertedRow(
            note,
            { id: 7, body: "first version", status: "draft" },
            { body: "first version" }
        );

        appliedRow.undo();

        expect(note).toEqual({ body: "edited during the commit" });
    });
});
