import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { TemporalKind } from "#voltis/modules/Database/Schema/Types/TemporalKind";
import { currentDate } from "#voltis/modules/Database/Query/Helpers/currentDate";
import { now } from "#voltis/modules/Database/Query/Helpers/now";
import { users } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import type { SqlTypeNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";

/**
 * The temporal family. Two shapes here exist because the server
 * disagreed with the obvious emission: an interval literal's sign is
 * read per FIELD, so a backwards shift binds the magnitude and flips
 * the operator; and `date + interval` answers a timestamp, so a date's
 * shift casts back to the type the column declares.
 */

const INTERVAL_CAST: SqlTypeNode = { kind: "sql_type", typeName: "interval", schemaName: null, isUserDefined: false, isArray: false };

function captureQueryBuildError(work: () => unknown): QueryBuildError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(QueryBuildError);

        return thrown as QueryBuildError;
    }

    throw new Error("expected the call to throw QueryBuildError, but it returned");
}

describe("TemporalExpression", () => {
    describe("comparisons", () => {
        test("before() and after() are the ordered operators under temporal names", () => {
            expect(users.createdAt.before(users.updatedAt as never).node).toMatchObject({ kind: "binary", operator: "<" });
            expect(users.createdAt.after(users.updatedAt as never).node).toMatchObject({ operator: ">" });
        });

        test.each([
            ["gt", ">", (): { readonly node: unknown } => users.createdAt.gt(users.updatedAt as never)],
            ["gte", ">=", (): { readonly node: unknown } => users.createdAt.gte(users.updatedAt as never)],
            ["lt", "<", (): { readonly node: unknown } => users.createdAt.lt(users.updatedAt as never)],
            ["lte", "<=", (): { readonly node: unknown } => users.createdAt.lte(users.updatedAt as never)],
        ])("the plain ordered operator %s() emits %p over the two temporal nodes", (_label, operator, build) => {
            expect(build().node).toMatchObject({ kind: "binary", operator, left: users.createdAt.node, right: users.updatedAt.node });
        });

        test("between() and notBetween() take two temporal bounds and bind a primitive comparand under the column's own type", () => {
            const bound = Instant.fromEpochMilliseconds(0);

            expect(users.createdAt.between(bound, users.updatedAt as never).node).toMatchObject({
                kind: "between",
                negated: false,
                low: { kind: "bind", value: bound },
                high: users.updatedAt.node,
            });
            expect(users.createdAt.notBetween(bound, bound).node).toMatchObject({ kind: "between", negated: true });
        });
    });

    describe("shifting by a Duration", () => {
        test("a positive duration binds its ISO form under an interval cast", () => {
            expect(users.createdAt.plus(Duration.ofDays(1)).node).toEqual({
                kind: "binary",
                operator: "+",
                left: { kind: "column", table: "users", column: "created_at", property: "createdAt" },
                right: { kind: "bind", value: "P1D", castTo: INTERVAL_CAST },
            });
        });

        test("minus() emits the subtraction with the same bound magnitude", () => {
            expect(users.createdAt.minus(Duration.ofDays(1)).node).toMatchObject({
                operator: "-",
                right: { kind: "bind", value: "P1D" },
            });
        });

        test("Regression: a NEGATIVE duration binds its magnitude and FLIPS the operator", () => {
            // The primitive renders a negative duration with a leading
            // sign (`-P1D`), which Postgres rejects: an interval
            // literal carries its sign per field. Binding the magnitude
            // and subtracting means the same instant and parses.
            const shifted = users.createdAt.plus(Duration.ofDays(-1));

            expect(shifted.node).toMatchObject({ operator: "-", right: { kind: "bind", value: "P1D" } });
        });

        test("a negative duration through minus() flips the other way, to an addition", () => {
            expect(users.createdAt.minus(Duration.ofDays(-1)).node).toMatchObject({ operator: "+", right: { kind: "bind", value: "P1D" } });
        });

        test("Regression: a DATE's shift casts back to date — `date + interval` answers a timestamp", () => {
            // Without the cast the value decoded as a LocalDateTime
            // under a type that says LocalDate.
            expect(users.born.plus(Duration.ofDays(1)).node).toEqual({
                kind: "cast",
                expression: {
                    kind: "binary",
                    operator: "+",
                    left: { kind: "column", table: "users", column: "born", property: "born" },
                    right: { kind: "bind", value: "P1D", castTo: INTERVAL_CAST },
                },
                targetType: { kind: "sql_type", typeName: "date", schemaName: null, isUserDefined: false, isArray: false },
            });
        });

        test.each([
            ["hours", Duration.ofHours(2)],
            ["minutes", Duration.ofMinutes(30)],
            ["seconds", Duration.ofSeconds(5)],
        ])("a duration carrying %s is refused on a date, naming the cast that makes it work", (_label, duration) => {
            const error = captureQueryBuildError(() => users.born.plus(duration));

            expect(error.message).toContain("a date shifts by date-level units only (years, months, weeks, days)");
            expect(error.message).toContain("cast(column, timestamp()).plus(duration)");
        });

        test("a timestamp column takes a time-level duration — only the date kind is restricted", () => {
            expect(users.updatedAt.plus(Duration.ofHours(2)).node).toMatchObject({ operator: "+" });
        });

        test("the shifted value keeps the receiver's temporal kind on its ordering", () => {
            expect(users.createdAt.plus(Duration.ofDays(1)).asc().node.temporalKind).toBe(TemporalKind.Instant);
        });
    });

    describe("zones and parts", () => {
        test("atZone() wraps the column in an at-time-zone node carrying the zone name", () => {
            expect(users.createdAt.atZone("Europe/London").node).toEqual({
                kind: "at_time_zone",
                expression: { kind: "column", table: "users", column: "created_at", property: "createdAt" },
                zone: "Europe/London",
            });
        });

        test("an empty zone name is refused", () => {
            expect(captureQueryBuildError(() => users.createdAt.atZone("")).message)
                .toContain("atZone() needs a non-empty IANA time zone name");
        });

        test.each([
            ["a timestamp", (): unknown => (users.updatedAt as never as { atZone(zone: string): unknown }).atZone("UTC")],
            ["a date", (): unknown => (users.born as never as { atZone(zone: string): unknown }).atZone("UTC")],
            ["a time", (): unknown => (users.wake as never as { atZone(zone: string): unknown }).atZone("UTC")],
        ])("atZone() on %s is refused — a zone-free temporal already has its parts directly", (_label, work) => {
            expect(captureQueryBuildError(work).message)
                .toContain("atZone() applies to a timestamptz — a zone-free temporal already has its parts directly");
        });

        test("a date part on a timestamptz is refused until a zone is chosen — the day boundary depends on it", () => {
            const error = captureQueryBuildError(() => (users.createdAt as never as { year(): unknown }).year());

            expect(error.message).toContain("date parts on a timestamptz need atZone(zone) first — the day boundary depends on the zone");
        });

        test.each([
            ["a timestamp", (): { readonly node: unknown } => (users.updatedAt as never as { year(): { readonly node: unknown } }).year()],
            ["a date", (): { readonly node: unknown } => (users.born as never as { year(): { readonly node: unknown } }).year()],
        ])("%s extracts its parts directly — the kind carries no zone to resolve", (_label, build) => {
            expect(build().node).toMatchObject({ kind: "extract", field: "year" });
        });

        test("after atZone() the parts extract over the zoned expression", () => {
            expect(users.createdAt.atZone("Europe/London").year().node).toEqual({
                kind: "extract",
                field: "year",
                expression: {
                    kind: "at_time_zone",
                    expression: { kind: "column", table: "users", column: "created_at", property: "createdAt" },
                    zone: "Europe/London",
                },
            });
        });

        test("a part is numeric, so it composes with the numeric operators", () => {
            expect(users.born.year().family).toBe(ColumnFamily.Numeric);
        });

        test.each([
            ["year", "year"],
            ["month", "month"],
            ["day", "day"],
            ["hour", "hour"],
            ["minute", "minute"],
            ["second", "second"],
        ])("%s() extracts the %p field, on a zone-free temporal and on a zoned one alike", (part, field) => {
            const zoneFree = (users.updatedAt as never as Record<string, () => { readonly node: unknown }>)[part]();
            const zoned = (users.createdAt.atZone("UTC") as never as Record<string, () => { readonly node: unknown }>)[part]();

            expect(zoneFree.node).toMatchObject({ kind: "extract", field });
            expect(zoned.node).toMatchObject({ kind: "extract", field, expression: { kind: "at_time_zone" } });
        });

        test("date() and time() cast a zoned value to the part of it being asked for", () => {
            expect(users.createdAt.atZone("UTC").date().node).toMatchObject({ kind: "cast", targetType: { typeName: "date" } });
            expect(users.createdAt.atZone("UTC").time().node).toMatchObject({ kind: "cast", targetType: { typeName: "time" } });
        });

        test("a zone-free timestamp projects its date() and time() directly, each carrying the projected kind", () => {
            const projectedDate = (users.updatedAt as never as { date(): { readonly node: unknown; readonly temporalKind: TemporalKind } }).date();
            const projectedTime = (users.updatedAt as never as { time(): { readonly node: unknown; readonly temporalKind: TemporalKind } }).time();

            expect(projectedDate.node).toMatchObject({ kind: "cast", targetType: { typeName: "date" }, expression: users.updatedAt.node });
            expect(projectedDate.temporalKind).toBe(TemporalKind.LocalDate);
            expect(projectedTime.node).toMatchObject({ kind: "cast", targetType: { typeName: "time" } });
            expect(projectedTime.temporalKind).toBe(TemporalKind.LocalTime);
        });

        test("a zoned value orders as a timestamp — the kind its keyset boundary casts back to", () => {
            expect(users.createdAt.atZone("UTC").asc().node.temporalKind).toBe(TemporalKind.LocalDateTime);
        });
    });

    describe("the temporal helpers", () => {
        test("now() and currentDate() emit their server functions under their own default keys", () => {
            expect(now().node).toEqual({ kind: "function", name: "now", arguments: [] });
            expect(currentDate().node).toEqual({ kind: "function", name: "current_date", arguments: [] });
            expect(now().$as).toBe("now");
            expect(currentDate().$as).toBe("currentDate");
        });

        test("both are never-null — the server always answers", () => {
            expect(now().isNeverNull).toBe(true);
            expect(currentDate().isNeverNull).toBe(true);
        });

        test("now() carries the instant kind, so a keyset ordering over it is cast back correctly", () => {
            expect(now().asc().node.temporalKind).toBe(TemporalKind.Instant);
        });
    });
});
