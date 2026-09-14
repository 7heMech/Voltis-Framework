import { Instant } from "@voltis/modules/DateTime/Instant";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import type { OrderItemNode } from "@voltis/modules/Database/Query/Ast/ProjectionNode";
import type { SelectStatementNode } from "@voltis/modules/Database/Query/Ast/StatementNode";

/**
 * What binds a cursor to its query: sixteen hex characters of SHA-256
 * over the stable JSON of the query's SHAPE — the row-determining
 * clauses (`with`, the sources and joins, `where`, `groupBy`,
 * `having`) and the resolved ordering, plus the caller's `scope` — so
 * a cursor minted on one query is refused by any other, and the
 * fingerprint doubles as the AAD of a protected token.
 *
 * Two reductions keep the shape a SHAPE: every bind node is hashed
 * with its value erased (`createdAt.gt(thirtyDaysAgo)` computed per
 * request must not invalidate every cursor — the cursor is bound to
 * the query, not to one evaluation of it), and every table source
 * reduces to its identity — kind, name, schema, alias — so a column
 * added to a declaration changes nothing, while `alias(users, "u")`
 * and `alias(orders, "u")` stay distinct.
 *
 * `scope` is the application's binding beyond the query — a tenant,
 * a user — for endpoints where the same query serves different
 * callers: a cursor minted under one scope is invalid under another.
 */
export class KeysetFingerprint
{
    public static readonly LENGTH: number = 16;

    public static of(node: SelectStatementNode, ordering: readonly OrderItemNode[], scope: string | null): string
    {
        const shape = {
            with: node.with,
            from: node.from,
            joins: node.joins,
            where: node.where,
            groupBy: node.groupBy,
            having: node.having,
            orderBy: ordering.map((item) => ({ expression: item.expression, direction: item.direction, nulls: item.nulls })),
            scope,
        };
        const hasher = new Bun.CryptoHasher("sha256");

        hasher.update(JSON.stringify(KeysetFingerprint.stableForm(shape)));

        return hasher.digest("hex").slice(0, KeysetFingerprint.LENGTH);
    }

    /** The value with sorted keys, binds erased, table sources reduced to identity, and every value kind spelt unambiguously. */
    private static stableForm(value: unknown): unknown
    {
        if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean")
        {
            return value;
        }

        if (typeof value === "bigint")
        {
            return { $bigint: value.toString() };
        }

        if (value instanceof Instant)
        {
            return { $instant: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof LocalDate)
        {
            return { $date: value.toIso() };
        }

        if (value instanceof LocalDateTime)
        {
            return { $datetime: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof LocalTime)
        {
            return { $time: value.toIso({ precision: IsoPrecision.Milliseconds }) };
        }

        if (value instanceof Date)
        {
            return { $instant: value.toISOString() };
        }

        if (value instanceof Uint8Array)
        {
            return { $bytes: Buffer.from(value).toString("hex") };
        }

        if (Array.isArray(value))
        {
            return value.map((element) => KeysetFingerprint.stableForm(element));
        }

        if (typeof value === "object")
        {
            return KeysetFingerprint.stableRecord(value as Record<string, unknown>);
        }

        return { $unknown: String(value) };
    }

    private static stableRecord(record: Record<string, unknown>): Record<string, unknown>
    {
        if (record["kind"] === "bind")
        {
            return { kind: "bind", castTo: KeysetFingerprint.stableForm(record["castTo"]) };
        }

        if (record["kind"] === "table")
        {
            return { kind: "table", name: record["name"], schema: record["schema"], alias: record["alias"] };
        }

        const sorted: Record<string, unknown> = {};

        for (const key of Object.keys(record).sort())
        {
            sorted[key] = KeysetFingerprint.stableForm(record[key]);
        }

        return sorted;
    }
}
