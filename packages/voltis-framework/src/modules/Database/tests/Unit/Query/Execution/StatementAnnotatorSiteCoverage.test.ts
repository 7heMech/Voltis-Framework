import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/**
 * A drift guard over the module's own source: EVERY statement that
 * reaches a driver from an execution path goes out annotated.
 *
 * The annotator has no exemption list by design — a statement that
 * slipped past it would be invisible in `pg_stat_activity` and in the
 * server log exactly when someone is trying to trace it, and the miss
 * would be silent, because an unannotated statement runs perfectly
 * well. Reviews do not reliably catch a new execution path that
 * forgot one call, so this scan reads the five classes that send
 * statements and checks the argument of every `execute`, `executeRaw`
 * and `openCursor` call for the annotation.
 *
 * Scope: the classes that execute a USER's statement. The module's
 * own plumbing — the boot probe, the adapter's ping and session
 * reset, the driver's `search_path` establishment, and a
 * `StandaloneConnection`, which a queue worker's lease thread renews
 * its job's lease through, outside the pools — runs frameless and
 * unannotated by design: those statements have no route, command,
 * job or request to name, and annotating them would put a comment on
 * traffic nobody traces. They are outside the scan's scope, not
 * exempted from it, which is why the scan names its files rather than
 * sweeping the module and carrying a list of exceptions.
 */

const MODULE_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/** The classes that send a user's statement to a driver. A rename here fails the read, which is the intended alarm. */
const EXECUTION_PATH_FILES: readonly string[] = [
    "DatabaseConnection.ts",
    "Transactions/TransactionRunner.ts",
    "Transactions/TransactionSession.ts",
    "Transactions/SessionStreamLease.ts",
    "Internal/PooledStreamLease.ts",
];

const EXECUTION_CALL_PATTERN = /\.(execute|executeRaw|openCursor)\s*\(/g;

const ANNOTATION_CALLS: readonly string[] = ["annotate(", "annotateRawText("];

type ExecutionSite = {
    readonly method: string;
    readonly location: string;
    readonly argumentText: string;
};

/**
 * Blanks comment-only lines while keeping every other byte where it
 * was, so a documented example never counts as a call site and the
 * reported line numbers stay true.
 */
function withoutCommentLines(source: string): string
{
    return source
        .split("\n")
        .map((line) =>
        {
            const trimmed = line.trim();
            const isComment = trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");

            return isComment ? "" : line;
        })
        .join("\n");
}

/**
 * The text between one call's parentheses, read with balance so a
 * nested call travels with it — a naive read to the first `)` would
 * cut `execute(annotate(statement))` in half and hide the very thing
 * the scan looks for. String literals are skipped so a bracket inside
 * SQL text cannot unbalance the count.
 */
function readBalancedArgument(source: string, openParenIndex: number): string
{
    let depth = 0;
    let quote: string | null = null;

    for (let index = openParenIndex; index < source.length; index += 1)
    {
        const character = source[index] as string;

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
            continue;
        }

        if (character === "(")
        {
            depth += 1;
            continue;
        }

        if (character === ")")
        {
            depth -= 1;

            if (depth === 0)
            {
                return source.slice(openParenIndex + 1, index);
            }
        }
    }

    return source.slice(openParenIndex + 1);
}

function findExecutionSites(source: string, readablePath: string): ExecutionSite[]
{
    const scannable = withoutCommentLines(source);
    const sites: ExecutionSite[] = [];

    for (const match of scannable.matchAll(EXECUTION_CALL_PATTERN))
    {
        const openParenIndex = match.index + match[0].length - 1;
        const lineNumber = scannable.slice(0, match.index).split("\n").length;

        sites.push({
            method: match[1] as string,
            location: `${readablePath}:${lineNumber}`,
            argumentText: readBalancedArgument(scannable, openParenIndex),
        });
    }

    return sites;
}

function scanExecutionPaths(): readonly ExecutionSite[]
{
    return EXECUTION_PATH_FILES.flatMap(
        (relativePath) => findExecutionSites(readFileSync(join(MODULE_ROOT, relativePath), "utf-8"), relativePath)
    );
}

function isAnnotated(site: ExecutionSite): boolean
{
    return ANNOTATION_CALLS.some((annotationCall) => site.argumentText.includes(annotationCall));
}

describe("every execution path annotates the statement it sends", () => {
    test("the scanner recognises the shapes it must catch and ignore", () => {
        // The scan below is only as good as its reader: a pattern that
        // quietly stopped matching would report zero unannotated sites
        // forever. These samples pin both halves.
        const annotated = findExecutionSites("await connection.execute(this.annotator.annotate(statement));", "sample.ts");

        expect(annotated).toHaveLength(1);
        expect(annotated[0]?.method).toBe("execute");
        expect(isAnnotated(annotated[0] as ExecutionSite)).toBe(true);

        const bare = findExecutionSites("await connection.execute(statement);", "sample.ts");

        expect(isAnnotated(bare[0] as ExecutionSite)).toBe(false);

        // A nested call must travel with the argument, and a bracket
        // inside SQL text must not unbalance the read.
        const nested = findExecutionSites(
            "await connection.openCursor(\n    this.annotator.annotate(await cipher.encryptMarkedBinds(statement)),\n    batchSize\n);",
            "sample.ts"
        );

        expect(isAnnotated(nested[0] as ExecutionSite)).toBe(true);

        const withBracketInText = findExecutionSites(
            "await connection.executeRaw(this.annotator.annotateRawText(\"select ) from t\"));",
            "sample.ts"
        );

        expect(withBracketInText).toHaveLength(1);
        expect(isAnnotated(withBracketInText[0] as ExecutionSite)).toBe(true);

        // A documented example is prose, not a call site.
        expect(findExecutionSites("     * await connection.execute(statement);", "sample.ts")).toEqual([]);
    });

    test("the scan reaches the real execution paths — every named file contributes at least one site", () => {
        // Without this, a moved file or a renamed method would produce
        // an empty scan and the assertion below would pass over nothing.
        const sites = scanExecutionPaths();
        const filesWithSites = new Set(sites.map((site) => site.location.split(":")[0]));

        expect(sites.length).toBeGreaterThanOrEqual(9);
        expect([...filesWithSites].sort()).toEqual([...EXECUTION_PATH_FILES].sort());
    });

    test("no statement leaves an execution path unannotated", () => {
        const unannotatedSites = scanExecutionPaths().filter((site) => isAnnotated(site) === false);

        expect(unannotatedSites.map((site) => `${site.location} (${site.method})`)).toEqual([]);
    });

    test("both annotation surfaces are in use — the compiled path and the raw one", () => {
        const sites = scanExecutionPaths();

        expect(sites.some((site) => site.argumentText.includes("annotateRawText("))).toBe(true);
        expect(sites.some((site) => site.method === "openCursor")).toBe(true);
    });
});
