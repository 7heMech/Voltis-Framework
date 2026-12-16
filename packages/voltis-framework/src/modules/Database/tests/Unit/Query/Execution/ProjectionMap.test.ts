import { describe, expect, test } from "bun:test";

import { ColumnFamily } from "#voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import { ProjectionMap } from "#voltis/modules/Database/Query/Execution/ProjectionMap";
import { ProjectionShape } from "#voltis/modules/Database/Query/Execution/Types/ProjectionShape";
import type { ProjectionEntry } from "#voltis/modules/Database/Query/Execution/Types/ProjectionEntry";

/**
 * What the grammar emits beside a statement's text. The driver returns
 * rows keyed by internal aliases; this map is what turns them back
 * into rows keyed by property names, without any name guessing.
 */

function entry(alias: string, path: readonly string[], hidden: boolean = false): ProjectionEntry
{
    return { alias, path, family: ColumnFamily.Text, decode: DeclaredDecode.None, hidden };
}

describe("ProjectionMap", () => {
    test("carries its shape, its entries and its sources as given", () => {
        const map = new ProjectionMap(ProjectionShape.Flat, [entry("c0", ["email"])], []);

        expect(map.shape).toBe(ProjectionShape.Flat);
        expect(map.entries).toHaveLength(1);
        expect(map.sources).toEqual([]);
    });

    test("isNested answers from the shape rather than from the number of sources", () => {
        expect(new ProjectionMap(ProjectionShape.Flat, [], []).isNested).toBe(false);
        expect(new ProjectionMap(ProjectionShape.Nested, [], []).isNested).toBe(true);
    });

    test("visibleEntries() drops the hidden ones, keeping the rest in order", () => {
        const map = new ProjectionMap(
            ProjectionShape.Flat,
            [entry("c0", ["email"]), entry("c1", ["voltis_keyset_0"], true), entry("c2", ["plan"])],
            []
        );

        expect(map.visibleEntries().map((visible) => visible.alias)).toEqual(["c0", "c2"]);
    });

    test("a map of only hidden entries has no visible ones", () => {
        const map = new ProjectionMap(ProjectionShape.Flat, [entry("c0", ["k"], true)], []);

        expect(map.visibleEntries()).toEqual([]);
    });

    test("empty() is the map for a statement with no rows to assemble", () => {
        const empty = ProjectionMap.empty();

        expect(empty.entries).toEqual([]);
        expect(empty.sources).toEqual([]);
        expect(empty.isNested).toBe(false);
    });
});
