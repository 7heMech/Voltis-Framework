import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The domain layer is pure: no IO, and nothing from the persistence
 * layer, the application layer or an interface. Its files import the
 * Domain module itself, the datetime primitives an event is stamped
 * with, and the minification-safe name reader an entity's refusal
 * uses — nothing else, not even for a type, since a type import is
 * where a dependency on another layer starts. This scan reads the real
 * source, so a new import outside the list fails here.
 */

const graph = RuntimeImportGraph.ofFramework();
const DOMAIN_ROOT = join(graph.modulesRoot, "Domain");

/** The specifiers a Domain file may import, as prefixes or whole. */
const ALLOWED_SPECIFIER_PREFIXES = [
    "@voltis/modules/Domain/",
    "@voltis/modules/DateTime/",
];
const ALLOWED_SPECIFIERS = [
    "@voltis/modules/ExceptionHandling/readConstructorName",
];

function isAllowed(specifier: string): boolean
{
    return ALLOWED_SPECIFIERS.includes(specifier)
        || ALLOWED_SPECIFIER_PREFIXES.some((prefix) => specifier.startsWith(prefix));
}

describe("the domain layer's purity", () => {
    test("every import a Domain file makes, type-only ones included, names the Domain module, the DateTime module or readConstructorName", () => {
        const domainFiles = graph.sourceFilesUnder(DOMAIN_ROOT);

        const offenders = domainFiles.flatMap((filePath) => graph.importsOf(filePath)
            .filter((statement) => isAllowed(statement.specifier) === false)
            .map((statement) => `${graph.relativeToModules(filePath)} imports ${statement.specifier}`));

        // A new entry is a deliberate act: the domain layer gains a
        // dependency every application's domain then carries.
        expect(offenders).toEqual([]);
    });

    test("the scan sees the Domain module's files and the imports it allows from outside, so a clean result above is a real one", () => {
        const importsOutsideDomain = graph.sourceFilesUnder(DOMAIN_ROOT)
            .flatMap((filePath) => graph.importsOf(filePath))
            .map((statement) => statement.specifier)
            .filter((specifier) => specifier.startsWith("@voltis/modules/Domain/") === false);

        expect(importsOutsideDomain).toContain("@voltis/modules/DateTime/Clock");
        expect(importsOutsideDomain).toContain("@voltis/modules/ExceptionHandling/readConstructorName");
    });
});
