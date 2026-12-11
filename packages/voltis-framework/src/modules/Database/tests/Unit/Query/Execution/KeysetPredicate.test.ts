import { describe, expect, test } from "bun:test";

import { BinaryOperator } from "#voltis/modules/Database/Query/Ast/BinaryOperator";
import { KeysetPredicate } from "#voltis/modules/Database/Query/Execution/Internal/KeysetPredicate";
import { LogicalOperator } from "#voltis/modules/Database/Query/Ast/LogicalOperator";
import { boolean } from "#voltis/modules/Database/Schema/Helpers/boolean";
import { date } from "#voltis/modules/Database/Schema/Helpers/date";
import { enumType } from "#voltis/modules/Database/Schema/Helpers/enumType";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { time } from "#voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "#voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import type { BindNode, ExpressionNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * The keyset predicate binds a temporal key's boundary — the server's
 * own text, per `KeysetProjection` — back under the key's SQL type, so
 * `(created_at, id) > ($1::timestamptz, $2)` compares at the column's
 * microsecond precision rather than the datetime primitives'
 * millisecond one. Every other key binds as it is. The key stays bare
 * on the left so an index on it still serves.
 */

const events = table("events", {
    id: serial().primaryKey(),
    createdAt: timestamptz("created_at"),
    happenedAt: timestamp("happened_at"),
    happenedOn: date("happened_on"),
    happenedAtTime: time("happened_at_time"),
    rank: integer(),
    label: text(),
    kind: enumType("event_kind", ["click", "view"]),
    isPublic: boolean("is_public"),
});

/** The comparison operators a predicate node makes, in emission order — the left-to-right shape of the whole condition. */
function operatorsOf(node: ExpressionNode): readonly string[]
{
    switch (node.kind)
    {
        case "binary":
            return node.left.kind === "row" || node.right.kind === "bind"
                ? [node.operator]
                : [...operatorsOf(node.left), node.operator, ...operatorsOf(node.right)];
        case "logical":
            return node.operands.flatMap((operand) => operatorsOf(operand));
        default:
            return [];
    }
}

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

    describe("the comparison's shape, by ordering and direction", () => {
        test("a uniform ascending ordering is one row comparison, strictly greater — the rows beyond the boundary", () => {
            const predicate = KeysetPredicate.beyond([events.rank.asc().node, events.id.asc().node], [3, 9], false);

            expect(predicate.kind === "binary" && predicate.operator).toBe(BinaryOperator.GreaterThan);
            expect(predicate.kind === "binary" && predicate.left.kind).toBe("row");
            expect(predicate.kind === "binary" && predicate.left.kind === "row" && predicate.left.items).toEqual([events.rank.node, events.id.node]);
        });

        test("REVERSED flips every direction: the same ascending ordering walked backwards compares strictly less", () => {
            const predicate = KeysetPredicate.beyond([events.rank.asc().node, events.id.asc().node], [3, 9], true);

            expect(predicate.kind === "binary" && predicate.operator).toBe(BinaryOperator.LessThan);
        });

        test("INCLUSIVE admits the boundary row itself on the uniform form — the cursor an empty page hands back", () => {
            const forward = KeysetPredicate.beyond([events.rank.asc().node, events.id.asc().node], [3, 9], false, true);
            const backward = KeysetPredicate.beyond([events.rank.asc().node, events.id.asc().node], [3, 9], true, true);

            expect(forward.kind === "binary" && forward.operator).toBe(BinaryOperator.GreaterThanOrEqual);
            expect(backward.kind === "binary" && backward.operator).toBe(BinaryOperator.LessThanOrEqual);
        });

        test("a single key collapses to a plain comparison rather than a one-item row", () => {
            const predicate = KeysetPredicate.beyond([events.id.asc().node], [9], false);

            expect(predicate.kind === "binary" && predicate.left).toEqual(events.id.node);
            expect(predicate.kind === "binary" && predicate.right.kind).toBe("bind");
        });

        test("a mixed ordering expands to strict-or-equal-prefix alternatives, each direction its own operator", () => {
            const predicate = KeysetPredicate.beyond([events.rank.desc().node, events.id.asc().node], [3, 9], false);

            // rank < $1  OR  (rank = $1 AND id > $2)
            expect(operatorsOf(predicate)).toEqual([BinaryOperator.LessThan, BinaryOperator.Equal, BinaryOperator.GreaterThan]);
        });

        test("reversing a mixed ordering flips each step's direction individually", () => {
            const predicate = KeysetPredicate.beyond([events.rank.desc().node, events.id.asc().node], [3, 9], true);

            // rank > $1  OR  (rank = $1 AND id < $2)
            expect(operatorsOf(predicate)).toEqual([BinaryOperator.GreaterThan, BinaryOperator.Equal, BinaryOperator.LessThan]);
        });

        test("inclusive over a mixed ordering adds the all-equal alternative — the boundary row itself — as the LAST operand", () => {
            const predicate = KeysetPredicate.beyond([events.rank.desc().node, events.id.asc().node], [3, 9], false, true);

            expect(predicate.kind === "logical" && predicate.operands.length).toBe(3);
            expect(operatorsOf(predicate)).toEqual([
                BinaryOperator.LessThan,
                BinaryOperator.Equal, BinaryOperator.GreaterThan,
                BinaryOperator.Equal, BinaryOperator.Equal,
            ]);
        });

        test("the fixed-boundary cap over a single key is a plain at-or-before comparison", () => {
            const cap = KeysetPredicate.atOrBefore([events.id.asc().node], [9]);

            expect(cap.kind === "binary" && cap.operator).toBe(BinaryOperator.LessThanOrEqual);
            expect(cap.kind === "binary" && cap.left).toEqual(events.id.node);
            expect(bindsOf(cap).map((bind) => bind.value)).toEqual([9]);
        });

        test("numeric, text, enum and boolean keys bind their boundary bare — no cast, the driver typed the cell already", () => {
            const predicate = KeysetPredicate.beyond(
                [events.rank.asc().node, events.label.asc().node, events.kind.asc().node, events.isPublic.asc().node],
                [7, "n", "click", true],
                false
            );

            expect(bindsOf(predicate).map((bind) => bind.value)).toEqual([7, "n", "click", true]);
            expect(bindsOf(predicate).every((bind) => bind.castTo === null)).toBe(true);
        });
    });
});
