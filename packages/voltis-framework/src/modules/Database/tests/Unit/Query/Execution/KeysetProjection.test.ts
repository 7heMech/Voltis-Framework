import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { KeysetProjection } from "@voltis/modules/Database/Query/Execution/Internal/KeysetProjection";
import { SortDirection } from "@voltis/modules/Database/Query/Ast/SortDirection";
import { TemporalKind } from "@voltis/modules/Database/Schema/Types/TemporalKind";
import { coalesce } from "@voltis/modules/Database/Query/Helpers/coalesce";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";

/**
 * The hidden keyset entries carry a temporal key as the server's own
 * text: `created_at::text` reaches the driver under the text OID, so
 * the microseconds the datetime primitives cannot hold never get
 * truncated on the way back into the next boundary. Every other key
 * is projected as it is.
 */

const events = table("events", {
    id: serial().primary(),
    createdAt: timestamptz("created_at"),
    rank: integer(),
    deletedAt: timestamptz("deleted_at").nullable(),
});

describe("KeysetProjection", () => {
    describe("hiddenItems() carries a temporal key as text", () => {
        test("a timestamptz key is projected under a text cast with the text family; a numeric key stays bare and opaque", () => {
            const [temporalEntry, numericEntry] = KeysetProjection.hiddenItems([events.createdAt.desc().node, events.rank.asc().node]);

            expect(temporalEntry.hidden).toBe(true);
            expect(temporalEntry.outputKey).toBe("voltis_keyset_0");
            expect(temporalEntry.family).toBe(ColumnFamily.Text);
            expect(temporalEntry.expression.kind).toBe("cast");
            expect(temporalEntry.expression.kind === "cast" && temporalEntry.expression.targetType.typeName).toBe("text");
            expect(temporalEntry.expression.kind === "cast" && temporalEntry.expression.expression).toEqual(events.createdAt.node);

            expect(numericEntry.outputKey).toBe("voltis_keyset_1");
            expect(numericEntry.family).toBe(ColumnFamily.Opaque);
            expect(numericEntry.expression).toEqual(events.rank.node);
        });

        test("a temporal expression DERIVED from a column keeps the kind, so its boundary is cast too — the `coalesce()` the never-null guard recommends", () => {
            const [entry] = KeysetProjection.hiddenItems([coalesce(events.deletedAt, events.createdAt).desc().node]);

            expect(entry.expression.kind).toBe("cast");
            expect(entry.family).toBe(ColumnFamily.Text);
        });
    });

    describe("tieBreakerItem() is the primary key as an order item", () => {
        test("it is marked never-null whatever the column says, and carries no temporal kind for an integer key", () => {
            const item = KeysetProjection.tieBreakerItem(events.id, SortDirection.Descending);

            expect(item.direction).toBe(SortDirection.Descending);
            expect(item.isNeverNull).toBe(true);
            expect(item.temporalKind).toBeNull();
            expect(item.expression).toEqual(events.id.node);
        });

        test("a temporal column used as a tie-breaker keeps its kind — the boundary still travels as text", () => {
            const item = KeysetProjection.tieBreakerItem(events.createdAt, SortDirection.Ascending);

            expect(item.isNeverNull).toBe(true);
            expect(item.temporalKind).toBe(TemporalKind.Instant);
        });
    });
});
