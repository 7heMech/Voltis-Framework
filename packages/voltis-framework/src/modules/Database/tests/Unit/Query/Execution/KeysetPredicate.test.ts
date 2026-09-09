import { describe, expect, test } from "bun:test";

import { BinaryOperator } from "@voltis/modules/Database/Query/Ast/BinaryOperator";
import { KeysetPredicate } from "@voltis/modules/Database/Query/Execution/Internal/KeysetPredicate";
import { LogicalOperator } from "@voltis/modules/Database/Query/Ast/LogicalOperator";
import { date } from "@voltis/modules/Database/Schema/Helpers/date";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { time } from "@voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { BindNode, ExpressionNode } from "@voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * The keyset predicate binds a temporal key's boundary — the server's
 * own text, per `KeysetProjection` — back under the key's SQL type, so
 * `(created_at, id) > ($1::timestamptz, $2)` compares at the column's
 * microsecond precision rather than the datetime primitives'
 * millisecond one. Every other key binds as it is. The key stays bare
 * on the left so an index on it still serves.
 */

const events = table("events", {
    id: serial().primary(),
    createdAt: timestamptz("created_at"),
    happenedAt: timestamp("happened_at"),
    happenedOn: date("happened_on"),
    happenedAtTime: time("happened_at_time"),
    rank: integer(),
    label: text(),
});

/** The binds a predicate node carries, in emission order — the right-hand side of every comparison it makes. */
function bindsOf(node: ExpressionNode): readonly BindNode[]
{
    switch (node.kind)
    {
        case "bind":
            return [node];
        case "binary":
            return [...bindsOf(node.left), ...bindsOf(node.right)];
        case "logical":
            return node.operands.flatMap((operand) => bindsOf(operand));
        case "row":
            return node.items.flatMap((item) => bindsOf(item));
        default:
            return [];
    }
}

describe("KeysetPredicate", () => {
    describe("a temporal key binds its boundary text back under the key's own SQL type", () => {
        test("timestamptz, timestamp, date and time keys each cast to their declared type; a numeric key binds bare", () => {
            const predicate = KeysetPredicate.beyond(
                [
                    events.createdAt.asc().node,
                    events.happenedAt.asc().node,
                    events.happenedOn.asc().node,
                    events.happenedAtTime.asc().node,
                    events.rank.asc().node,
                ],
                ["2026-01-01 12:00:00.123456+00", "2026-01-01 12:00:00.123456", "2026-01-01", "12:00:00.123456", 7],
                false
            );

            expect(bindsOf(predicate).map((bind) => bind.castTo?.typeName ?? null)).toEqual(["timestamptz", "timestamp", "date", "time", null]);
        });

        test("Regression: the cast rides the row-comparison form (uniform directions) — the form the default `latest()` ordering takes", () => {
            const predicate = KeysetPredicate.beyond(
                [events.createdAt.desc().node, events.id.desc().node],
                ["2026-01-01 12:00:00.123456+00", 42],
                false
            );

            expect(predicate.kind).toBe("binary");
            expect(predicate.kind === "binary" && predicate.operator).toBe(BinaryOperator.LessThan);
            expect(predicate.kind === "binary" && predicate.right.kind).toBe("row");

            const [boundaryBind, tieBreakerBind] = bindsOf(predicate);

            expect(boundaryBind.value).toBe("2026-01-01 12:00:00.123456+00");
            expect(boundaryBind.castTo?.typeName).toBe("timestamptz");
            expect(tieBreakerBind.value).toBe(42);
            expect(tieBreakerBind.castTo).toBeNull();
        });

        test("the cast rides the expanded form too (mixed directions) — every equality prefix and every strict step alike", () => {
            const predicate = KeysetPredicate.beyond(
                [events.createdAt.desc().node, events.id.asc().node],
                ["2026-01-01 12:00:00.123456+00", 42],
                false
            );

            expect(predicate.kind).toBe("logical");
            expect(predicate.kind === "logical" && predicate.operator).toBe(LogicalOperator.Or);

            // `created_at < $1` OR (`created_at = $1` AND `id > $2`): the
            // temporal boundary is bound twice, cast both times.
            const temporalBinds = bindsOf(predicate).filter((bind) => bind.value === "2026-01-01 12:00:00.123456+00");

            expect(temporalBinds.length).toBe(2);
            expect(temporalBinds.every((bind) => bind.castTo?.typeName === "timestamptz")).toBe(true);
        });

        test("the fixed-boundary cap of a chunk walk casts the same way", () => {
            const cap = KeysetPredicate.atOrBefore(
                [events.createdAt.asc().node, events.id.asc().node],
                ["2026-01-01 12:00:00.999999+00", 9]
            );

            expect(cap.kind === "binary" && cap.operator).toBe(BinaryOperator.LessThanOrEqual);
            expect(bindsOf(cap).map((bind) => bind.castTo?.typeName ?? null)).toEqual(["timestamptz", null]);
        });

        test("the key itself stays bare on the left — the cast is on the bound boundary, never on the column", () => {
            const predicate = KeysetPredicate.beyond([events.createdAt.asc().node], ["2026-01-01 12:00:00.123456+00"], false);

            expect(predicate.kind === "binary" && predicate.left).toEqual(events.createdAt.node);
        });
    });
});
