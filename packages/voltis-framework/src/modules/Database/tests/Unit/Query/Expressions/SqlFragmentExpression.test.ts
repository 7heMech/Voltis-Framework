import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { archive, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { sql } from "@voltis/modules/Database/Query/Helpers/sql";

/**
 * `sql` inside the builder is the escape hatch to an expression the
 * algebra cannot spell. It carries the fragment as it was written and
 * tracks the aliases its INTERPOLATED columns referenced, so a
 * fragment mentioning a joined table still counts as a reference to it
 * — otherwise the scope check would refuse a legal query, or admit an
 * unjoined one.
 */

describe("SqlFragmentExpression", () => {
    test("wraps the fragment as written, values and all", () => {
        const fragment = sql`lower(${users.email})`;

        expect(fragment.node).toMatchObject({ kind: "sql_fragment" });
    });

    test("is opaque — nothing about a hand-written fragment tells the builder what family it is", () => {
        expect(sql`lower(${users.email})`.family).toBe(ColumnFamily.Opaque);
    });

    test("carries NO default key, so it must be given one with as() before it can be selected", () => {
        expect(sql`lower(${users.email})`.$as).toBeNull();
    });

    test("tracks the aliases of every interpolated column, in first-seen order", () => {
        expect(sql`lower(${users.email}) = lower(${archive.email})`.referencedAliases).toEqual(["users", "archive"]);
    });

    test("a fragment with no interpolated column references nothing", () => {
        expect(sql`current_setting('x')`.referencedAliases).toEqual([]);
    });

    test("a plain value interpolation contributes no alias — only expressions carry references", () => {
        expect(sql`${users.email} = ${"ada@example.com"}`.referencedAliases).toEqual(["users"]);
    });

    test("is not never-null — a hand-written expression makes no promise the builder can rely on", () => {
        expect(sql`lower(${users.email})`.isNeverNull).toBe(false);
    });
});
