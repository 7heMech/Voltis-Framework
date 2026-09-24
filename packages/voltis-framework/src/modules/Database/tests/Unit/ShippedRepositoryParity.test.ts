import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * create-voltis template is the canonical userland blueprint and the
 * example-app is its populated expression, and
 * `shared/Infrastructure/Persistence/Repository.ts` is maintained
 * byte-identical between the two.
 *
 * The parity matters because that file is the top of every concrete
 * repository's inheritance chain: the one place an app knows both the
 * domain entity and the table's row, through the abstract
 * `toDomain` / `toRow` pair over the declared `table`. Concrete
 * repositories extend it, never the framework directly, so a silent
 * fork between the copies would scaffold new apps from one contract
 * while the showcase app demonstrates another.
 *
 * The sibling `Schema/` directory is pinned beside it: it is where
 * `create:table` writes a declaration and where `schema:validate`
 * looks for them, so both shipped trees keep it present through an
 * empty `.gitkeep` before the first table exists.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

function resolveShippedPath(repositoryRelativePath: string): string
{
    return fileURLToPath(new URL(repositoryRelativePath, repositoryRoot));
}

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(resolveShippedPath(repositoryRelativePath), "utf-8");
}

const SHIPPED_REPOSITORY_BASE_PATHS = [
    "packages/create-voltis/template/shared/Infrastructure/Persistence/Repository.ts",
    "apps/example-app/shared/Infrastructure/Persistence/Repository.ts",
] as const;

const TEMPLATE_SCHEMA_DIRECTORY_PATH = "packages/create-voltis/template/shared/Infrastructure/Persistence/Schema/";
const EXAMPLE_APP_SCHEMA_DIRECTORY_PATH = "apps/example-app/shared/Infrastructure/Persistence/Schema/";

const SHIPPED_SCHEMA_DIRECTORY_PATHS = [
    TEMPLATE_SCHEMA_DIRECTORY_PATH,
    EXAMPLE_APP_SCHEMA_DIRECTORY_PATH,
] as const;

describe("shipped repository base parity", () => {
    test("the template's shared/Infrastructure/Persistence/Repository.ts and the example-app's are byte-identical — the app-level repository contract cannot fork silently", () => {
        const [templateRepositoryBase, exampleAppRepositoryBase] = SHIPPED_REPOSITORY_BASE_PATHS.map(readShippedFile);

        expect(exampleAppRepositoryBase).toBe(templateRepositoryBase);
    });

    test("both shipped bases carry the abstract entity-to-row bridge over a declared table — the toDomain / toRow pair and the TableReference import survive in each", () => {
        // The parity check alone would stay green if BOTH copies lost
        // the abstract seam together; this pins the contract every
        // concrete repository extends surviving in the shipped
        // artefacts, and the one import path for the table reference.
        for (const shippedPath of SHIPPED_REPOSITORY_BASE_PATHS)
        {
            const shippedRepositoryBase = readShippedFile(shippedPath);

            expect(shippedRepositoryBase).toContain("import type { TableReference } from 'voltis/database';");
            expect(shippedRepositoryBase).toContain("export abstract class Repository<EntityType, RowType>");
            expect(shippedRepositoryBase).toContain("protected abstract readonly table: TableReference<string, {}>;");
            expect(shippedRepositoryBase).toContain("protected abstract toDomain(row: RowType): EntityType;");
            expect(shippedRepositoryBase).toContain("protected abstract toRow(entity: EntityType): RowType;");
        }
    });
});

describe("shipped schema directory parity", () => {
    test("both shipped trees keep shared/Infrastructure/Persistence/Schema/ present through an empty .gitkeep — the directory create:table targets exists before the first table is declared", () => {
        for (const schemaDirectoryPath of SHIPPED_SCHEMA_DIRECTORY_PATHS)
        {
            const gitkeepPath = `${schemaDirectoryPath}.gitkeep`;

            expect(existsSync(resolveShippedPath(gitkeepPath))).toBe(true);
            expect(readShippedFile(gitkeepPath)).toBe("");
        }
    });

    test("the template's Schema/ directory holds nothing but the .gitkeep placeholder — a scaffolded app starts with no table declared", () => {
        // The example-app's Schema/ may grow tables as the showcase
        // grows, so only the placeholder's presence is pinned there;
        // the template is the blueprint every new app is copied from,
        // and any declaration left in it would ship to every app.
        //
        // Finder writes a gitignored `.DS_Store` into any folder it
        // opens; it never ships, so it is not an entry this guard
        // counts.
        const shippedEntries = readdirSync(resolveShippedPath(TEMPLATE_SCHEMA_DIRECTORY_PATH))
            .filter((entry) => entry !== ".DS_Store");

        expect(shippedEntries).toEqual([".gitkeep"]);
    });
});
