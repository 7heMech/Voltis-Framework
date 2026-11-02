import { describe, expect, test } from "bun:test";

import { KeyColumnTypes } from "@voltis/modules/Database/Orm/Internal/KeyColumnTypes";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { bigserial } from "@voltis/modules/Database/Schema/Helpers/bigserial";
import { boolean } from "@voltis/modules/Database/Schema/Helpers/boolean";
import { bytea } from "@voltis/modules/Database/Schema/Helpers/bytea";
import { citext } from "@voltis/modules/Database/Schema/Helpers/citext";
import { date } from "@voltis/modules/Database/Schema/Helpers/date";
import { doublePrecision } from "@voltis/modules/Database/Schema/Helpers/doublePrecision";
import { enumType } from "@voltis/modules/Database/Schema/Helpers/enumType";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { json } from "@voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { numeric } from "@voltis/modules/Database/Schema/Helpers/numeric";
import { real } from "@voltis/modules/Database/Schema/Helpers/real";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "@voltis/modules/Database/Schema/Helpers/smallint";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { time } from "@voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { tsvector } from "@voltis/modules/Database/Schema/Helpers/tsvector";
import { uuid } from "@voltis/modules/Database/Schema/Helpers/uuid";
import { uuidPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/uuidPrimaryKey";
import { varchar } from "@voltis/modules/Database/Schema/Helpers/varchar";
import { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

type AnyColumnDefinition = ColumnDefinition<ColumnState, ColumnFamily, string>;

const targets = table("targets", { id: idPrimaryKey() });

/**
 * The column types the ORM keys rows by. A key is tracked and written
 * by its decoded value, so a type is supported only where that value
 * names exactly one stored value; every other type is refused as a key.
 */
describe("KeyColumnTypes", () => {
    test.each<[string, () => AnyColumnDefinition]>([
        ["smallint", () => smallint()],
        ["integer", () => integer()],
        ["bigint", () => bigint()],
        ["serial", () => serial()],
        ["bigserial", () => bigserial()],
        ["idPrimaryKey()", () => idPrimaryKey()],
        ["foreignId()", () => foreignId((): ReferencedColumn => targets.id)],
        ["uuid", () => uuid()],
        ["uuidPrimaryKey()", () => uuidPrimaryKey()],
        ["text", () => text()],
        ["varchar", () => varchar(40)],
        ["citext", () => citext()],
        ["date", () => date()],
        ["an enum", () => enumType("status", ["active", "archived"])],
        ["bytea", () => bytea()],
        ["jsonb", () => jsonb<unknown>()],
        ["an array of text", () => text().array()],
        ["an array of dates", () => date().array()],
        ["an array of jsonb", () => jsonb<unknown>().array()],
    ])("%s is a key type the ORM supports", (_description, buildColumn) => {
        expect(KeyColumnTypes.isSupported(buildColumn())).toBe(true);
    });

    test.each<[string, () => AnyColumnDefinition]>([
        ["timestamptz, which decodes to milliseconds while the server stores microseconds", () => timestamptz()],
        ["timestamp", () => timestamp()],
        ["time", () => time()],
        ["numeric, which writes one value in several ways", () => numeric()],
        ["real", () => real()],
        ["double precision", () => doublePrecision()],
        ["boolean", () => boolean()],
        ["json, which has no equality", () => json<unknown>()],
        ["vector", () => vector(3)],
        ["tsvector", () => tsvector()],
        ["an array of a type it does not support", () => timestamptz().array()],
    ])("%s is refused as a key", (_description, buildColumn) => {
        expect(KeyColumnTypes.isSupported(buildColumn())).toBe(false);
    });

    test("the refusal names the column and its type, why, and the way round it", () => {
        expect(KeyColumnTypes.unsupportedKeyProblem("the primary-key column 'takenAt' of table 'readings'", "timestamptz")).toBe(
            "the primary-key column 'takenAt' of table 'readings' is a 'timestamptz' column, which the ORM does not key rows " +
            "by yet: a value read from a column of that type can stand for more than one stored value, so the ORM could " +
            "take one row for another. Key the table by an integer, uuid, text, date or enum column, or read and write it " +
            "through the query builder."
        );
    });
});
