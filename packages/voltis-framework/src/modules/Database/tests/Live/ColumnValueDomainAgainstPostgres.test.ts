import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { ColumnValueDomain } from "#voltis/modules/Database/Schema/ColumnValueDomain";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";

/**
 * The finders' key judge against the server it models. Each spelling is
 * sent to Postgres as a bound parameter cast to the key column's type
 * (`select $1::int4`), and the server's answer — read, or refused with
 * a data exception (SQLSTATE class 22) — must be the judge's verdict.
 * The judge decides which keys a finder reports missing without a
 * query: a spelling it called unreadable that the server reads would
 * hide a row, and one it called readable that the server refuses would
 * fail the statement, and inside a transaction the whole transaction.
 *
 * Lone surrogates are left out: the framework refuses them before any
 * server sees them (`LoneSurrogateBindsAgainstPostgres`), so the
 * server's answer for one says nothing about the judge.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "column_domain" });

const CANONICAL_UUID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";

/** Spellings every integer type is asked about, beside each type's own bounds. */
const INTEGER_SPELLINGS: readonly string[] = [
    "1", "01", "007", "+1", "-1", "-0", "0", "+0",
    " 1", "1 ", "\t\n\v\f\r7\r\n", "\v1", "\f1",
    "0x1F", "0X1f", "0o17", "0O17", "0b101", "0B101", "-0x10", "+0x10",
    "1_000", "1_0_0", "0x_1F", "0o_7", "0b_1", "0x1_F",
    "", "   ", "-", "+", "+-1", "--1", "- 1", "1 2",
    "1.0", "1.5", ".5", "1.", "1e3", "1E3", "abc", "12abc", "0x1G",
    "_1", "1_", "1__0", "0x", "0x1_", "0x__1", "0o", "0b", "0b2", "0o8", "0xg", "00x10", "0_x10",
    "\u0661\u0662",          // Arabic-Indic digits
    "\uFF11",                // a fullwidth digit one
    "1\u00A0",               // a no-break space after the number
    "\u00A01",               // and before it
    "\u30001",               // an ideographic space
    "1\u2028",               // a line separator
    "1\u0085",               // a next-line control
    "1\u0000",               // NUL
    "NaN", "Infinity", "-Infinity", "1e+21", "0.30000000000000004", "true", "false",
    "9007199254740992",
    `${"0".repeat(10_000)}7`,
    `0x${"0".repeat(10_000)}7`,
    "9".repeat(100),
];

/** Each integer type's bounds and their neighbours, in decimal and in each prefixed base. */
const INTEGER_BOUND_SPELLINGS: Readonly<Record<"int2" | "int4" | "int8", readonly string[]>> = {
    int2: ["32767", "-32768", "32768", "-32769", "0x7FFF", "0x8000", "-0x8000", "-0x8001", "0o77777", "0o100000", "0b111111111111111", "0b1000000000000000", "-0b1000000000000000"],
    int4: ["2147483647", "-2147483648", "2147483648", "-2147483649", "0x7FFFFFFF", "0x80000000", "-0x80000000", "-0x80000001", "0o17777777777", "0o20000000000", "-0o20000000000"],
    int8: [
        "9223372036854775807", "-9223372036854775808", "9223372036854775808", "-9223372036854775809",
        "0x7FFFFFFFFFFFFFFF", "0x8000000000000000", "-0x8000000000000000", "-0x8000000000000001",
        "0o777777777777777777777", "0o1000000000000000000000", "-0o1000000000000000000000",
        `0b${"1".repeat(63)}`, `0b1${"0".repeat(63)}`, `-0b1${"0".repeat(63)}`,
        `${"0".repeat(10_000)}9223372036854775807`, `-${"0".repeat(10_000)}9223372036854775808`,
    ],
};

const UUID_SPELLINGS: readonly string[] = [
    CANONICAL_UUID,
    CANONICAL_UUID.toUpperCase(),
    `{${CANONICAL_UUID}}`,
    "a0eebc999c0b4ef8bb6d6bb9bd380a11",
    "{a0eebc999c0b4ef8bb6d6bb9bd380a11}",
    "a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11",
    "A0eEbC99-9c0B-4Ef8-bB6d-6bB9bD380a11",
    CANONICAL_UUID.slice(0, -1),
    `${CANONICAL_UUID}1`,
    `g${CANONICAL_UUID.slice(1)}`,
    `-${CANONICAL_UUID}`,
    `${CANONICAL_UUID}-`,
    "a0eebc99--9c0b-4ef8-bb6d-6bb9bd380a11",
    "a0e-ebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
    `{${CANONICAL_UUID}`,
    `${CANONICAL_UUID}}`,
    `[${CANONICAL_UUID}]`,
    `urn:uuid:${CANONICAL_UUID}`,
    ` ${CANONICAL_UUID}`,
    `${CANONICAL_UUID} `,
    `${CANONICAL_UUID}\n`,
    `${CANONICAL_UUID}\u0000`,
    "",
    "5",
    "not-a-uuid",
];

const TEXT_SPELLINGS: readonly string[] = [
    "",
    "01",
    " 1",
    "plain",
    "\u{1F642}",
    "e\u0301",
    "\uFEFF",
    "line\u2028separator",
    "x".repeat(10_000),
    "\u0000",
    "a\u0000b",
    "trailing\u0000",
];

/**
 * Key cells of the kinds the driver sends as `String()` writes them, so
 * the judge's reading of them is checked as the driver really sends it.
 */
const NON_STRING_CELLS: readonly DatabaseValue[] = [
    1,
    -0,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    1e21,
    2 ** 53,
    0.1 + 0.2,
    7n,
    2n ** 63n,
    -(2n ** 63n),
    true,
];

type KeyTypeCase = {
    readonly sqlType: string;
    readonly castType: string;
    readonly spellings: readonly string[];
};

const KEY_TYPE_CASES: readonly KeyTypeCase[] = [
    { sqlType: "int2", castType: "int2", spellings: [...INTEGER_SPELLINGS, ...INTEGER_BOUND_SPELLINGS.int2] },
    { sqlType: "int4", castType: "int4", spellings: [...INTEGER_SPELLINGS, ...INTEGER_BOUND_SPELLINGS.int4] },
    { sqlType: "serial", castType: "int4", spellings: INTEGER_BOUND_SPELLINGS.int4 },
    { sqlType: "int8", castType: "int8", spellings: [...INTEGER_SPELLINGS, ...INTEGER_BOUND_SPELLINGS.int8] },
    { sqlType: "bigserial", castType: "int8", spellings: INTEGER_BOUND_SPELLINGS.int8 },
    { sqlType: "uuid", castType: "uuid", spellings: UUID_SPELLINGS },
    { sqlType: "text", castType: "text", spellings: TEXT_SPELLINGS },
    { sqlType: "varchar", castType: "varchar", spellings: TEXT_SPELLINGS },
    { sqlType: "citext", castType: "citext", spellings: TEXT_SPELLINGS },
];

/** What the server makes of `cell` cast to `castType`: read, or refused with a data exception. */
async function serverVerdictOf(cell: DatabaseValue, castType: string): Promise<"readable" | "unreadable">
{
    try
    {
        await harness.adminExecute(`select $1::${castType} as value`, [cell]);

        return "readable";
    }
    catch (refusal)
    {
        // A data exception is the server refusing the input; anything
        // else is the run itself failing, and must not pass as a verdict.
        if (refusal instanceof QueryExecutionError && refusal.sqlState?.startsWith("22") === true)
        {
            return "unreadable";
        }

        throw refusal;
    }
}

/** Every cell on which the judge and the server disagree, shown as JSON so control characters stay visible. */
async function disagreementsOver(cells: readonly DatabaseValue[], sqlType: string, castType: string): Promise<readonly string[]>
{
    const disagreements: string[] = [];

    for (const cell of cells)
    {
        const judgeVerdict = ColumnValueDomain.judgeKeyInput(cell, sqlType);
        const serverVerdict = await serverVerdictOf(cell, castType);

        if (judgeVerdict !== serverVerdict)
        {
            const shownCell = typeof cell === "bigint" ? `${cell}n` : JSON.stringify(typeof cell === "string" && cell.length > 40 ? `${cell.slice(0, 40)}…` : cell);

            disagreements.push(`${shownCell}: the judge says ${judgeVerdict}, the server ${serverVerdict}`);
        }
    }

    return disagreements;
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    // The harness's reset drops `public` and every object in it, the
    // extension included, so citext is created afresh after each start.
    await harness.adminExecuteRaw("create extension if not exists citext schema public");
});

afterAll(async () => {
    await harness.stop();
});

describe("the finders' key judge agrees with PostgreSQL on every spelling", () => {
    for (const keyTypeCase of KEY_TYPE_CASES)
    {
        liveTest(`${keyTypeCase.sqlType} keys, cast as ${keyTypeCase.castType}`, async () => {
            expect(await disagreementsOver(keyTypeCase.spellings, keyTypeCase.sqlType, keyTypeCase.castType)).toEqual([]);
        }, 30_000);
    }

    liveTest("number, bigint and boolean cells, as the driver sends them, for int4, int8 and text keys", async () => {
        const disagreements = [
            ...await disagreementsOver(NON_STRING_CELLS, "int4", "int4"),
            ...await disagreementsOver(NON_STRING_CELLS, "int8", "int8"),
            ...await disagreementsOver(NON_STRING_CELLS, "text", "text"),
        ];

        expect(disagreements).toEqual([]);
    }, 30_000);
});
