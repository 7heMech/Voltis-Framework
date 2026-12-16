import { describe, expect, test } from "bun:test";

import { ChunkBoundary } from "#voltis/modules/Database/Types/ChunkBoundary";

/**
 * How a chunked walk treats rows that appear beyond its cursor while
 * it runs. The two members are a real behavioural fork — an open walk
 * picks such rows up and a fixed one cannot — so the option's
 * spellings reach userland code and are contract.
 */

describe("ChunkBoundary", () => {
    describe("as-const shape", () => {
        test("the two boundaries carry their option literals", () => {
            expect(ChunkBoundary.Open).toBe("open");
            expect(ChunkBoundary.Fixed).toBe("fixed");
        });

        test("the surface is locked at exactly two boundaries", () => {
            expect(Object.keys(ChunkBoundary).sort()).toEqual(["Fixed", "Open"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the reference and the bare literal narrow to the same union", () => {
            const fromConst: ChunkBoundary = ChunkBoundary.Fixed;
            const fromLiteral: ChunkBoundary = "fixed";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
