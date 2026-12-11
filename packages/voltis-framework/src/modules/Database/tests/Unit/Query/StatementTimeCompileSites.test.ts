import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * Every place the Database module hands a statement to the grammar —
 * compiling it, counting it, testing its existence, splicing it into a
 * template — passes the time its writes stamp, read from the framework
 * clock as it compiles. The grammar refuses a write that stamps when
 * the time is missing, but only that write, so a site that forgot it
 * would surface only for the one statement that needed the time. This
 * scan reads the real source, so a new site that passes nothing fails
 * here.
 */

const graph = RuntimeImportGraph.ofFramework();
const DATABASE_ROOT = join(graph.modulesRoot, "Database");

const GRAMMAR_CALL_PATTERN = /grammar\s*\.\s*(compile|compileCount|compileExists|compileExpression|spliceStatement)\s*\(/g;
const PASSES_THE_TIME_PATTERN = /compileOptions\(\)|statementTime\s*:|statementClock\(\)/;

/** The files that hand the grammar a statement, as paths under the modules root: a new one is a deliberate act. */
const FILES_WITH_COMPILE_SITES = [
    "Database/Query/Builders/DeleteQueryBuilder.ts",
    "Database/Query/Builders/InsertQueryBuilder.ts",
    "Database/Query/Builders/MergeQueryBuilder.ts",
    "Database/Query/Builders/ReturningQuery.ts",
    "Database/Query/Builders/SelectQueryBuilder.ts",
    "Database/Query/Builders/StatementBuilder.ts",
    "Database/Query/Builders/TruncateStatement.ts",
    "Database/Query/Builders/UpdateQueryBuilder.ts",
    "Database/Query/Execution/KeysetChunker.ts",
    "Database/Query/Execution/KeysetPaginator.ts",
];

type CompileSite = {
    readonly file: string;
    readonly line: number;
    readonly method: string;
    readonly argumentText: string;
};

/** The text between a call's opening parenthesis and the one that closes it, string literals skipped. */
function argumentTextFrom(source: string, openingIndex: number): string
{
    let depth = 0;
    let quote: string | null = null;

    for (let index = openingIndex; index < source.length; index += 1)
    {
        const character = source[index]!;

        if (quote !== null)
        {
            if (character === "\\")
            {
                index += 1;
            }
            else if (character === quote)
            {
                quote = null;
            }

            continue;
        }

        if (character === "\"" || character === "'" || character === "`")
        {
            quote = character;
        }
        else if (character === "(")
        {
            depth += 1;
        }
        else if (character === ")")
        {
            depth -= 1;

            if (depth === 0)
            {
                return source.slice(openingIndex + 1, index);
            }
        }
    }

    throw new Error(`a grammar call at offset ${openingIndex} never closes`);
}

/** Every call that hands the grammar a statement, in every shipped file of the Database module. */
function compileSites(): readonly CompileSite[]
{
    return graph.sourceFilesUnder(DATABASE_ROOT).flatMap((filePath) =>
    {
        const source = readFileSync(filePath, "utf8");

        return [...source.matchAll(GRAMMAR_CALL_PATTERN)].map((match) =>
        {
            const openingIndex = (match.index ?? 0) + match[0].length - 1;

            return {
                file: graph.relativeToModules(filePath),
                line: source.slice(0, match.index).split("\n").length,
                method: match[1] ?? "",
                argumentText: argumentTextFrom(source, openingIndex),
            };
        });
    });
}

describe("the statement time at every compile site", () => {
    test("every call that hands the grammar a statement passes the time its writes stamp", () => {
        const offenders = compileSites()
            .filter((site) => PASSES_THE_TIME_PATTERN.test(site.argumentText) === false)
            .map((site) => `${site.file}:${site.line} ${site.method}()`);

        // The fix is compileOptions(), or statementClock() where no
        // builder is at hand — never an exemption for the site.
        expect(offenders).toEqual([]);
    });

    test("the scan sees every file that compiles, the truncate and the existence test among them, so a clean result is a real one", () => {
        const sites = compileSites();

        expect([...new Set(sites.map((site) => site.file))].toSorted()).toEqual(FILES_WITH_COMPILE_SITES);
        expect(sites.some((site) => site.file.endsWith("TruncateStatement.ts") && site.method === "compile")).toBe(true);
        expect(sites.some((site) => site.file.endsWith("SelectQueryBuilder.ts") && site.method === "compileExists")).toBe(true);
        expect(sites.some((site) => site.file.endsWith("SelectQueryBuilder.ts") && site.method === "spliceStatement")).toBe(true);
    });
});
