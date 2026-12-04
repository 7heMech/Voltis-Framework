import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * create-voltis template is the canonical userland blueprint and the
 * example-app is its populated expression, and every shared BASE — a
 * file a new app's classes extend — is kept byte-identical between the
 * two: the domain bases, the application bases, the two repository
 * bases and the console command base. The app's wiring under `shared/`
 * may differ, since the example-app keeps its demos there:
 * `SharedModule.ts`, `Interface/Middleware/*`, the Vue application's
 * shell with its controller and routes, and the front end's entry,
 * client, router, page route type, record of who is signed in and
 * handling of errors no code caught under `resources/`.
 *
 * The repository bases matter most: every concrete repository extends
 * one of them, never the framework directly, so a silent fork between
 * the copies would scaffold new apps from one contract while the
 * showcase app demonstrates another.
 *
 * The sibling `Schema/` directory is pinned beside them: it is where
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

const TEMPLATE_SHARED_PATH = "packages/create-voltis/template/shared/";
const EXAMPLE_APP_SHARED_PATH = "apps/example-app/shared/";

/** Every shared base, by its path under `shared/`. */
const SHARED_BASE_PATHS = [
    "Application/Events/ApplicationEvent.ts",
    "Application/Events/Publisher.ts",
    "Application/Handlers/Handler.ts",
    "Application/Jobs/Job.ts",
    "Application/Listeners/Listener.ts",
    "Application/Listeners/Subscriber.ts",
    "Application/Mail/MailMessage.ts",
    "Application/Services/Service.ts",
    "Domain/AggregateRoot.ts",
    "Domain/DomainEvent.ts",
    "Domain/Entity.ts",
    "Domain/ValueObject.ts",
    "Infrastructure/Persistence/AggregateRepository.ts",
    "Infrastructure/Persistence/TableRepository.ts",
    "Interface/Commands/ConsoleCommand.ts",
] as const;

/** The template's shared files that are app wiring, which the example-app may extend with its demos. */
const SHARED_WIRING_PATHS = [
    "Interface/Controllers/AppShellController.ts",
    "Interface/Routes/csrf.routes.ts",
    "Interface/Routes/shell.routes.ts",
    "Interface/Views/AppShellView.ts",
    "SharedModule.ts",
    "resources/PageRoute.ts",
    "resources/UncaughtErrors.ts",
    "resources/auth.ts",
    "resources/client.ts",
    "resources/main.ts",
    "resources/router.ts",
] as const;

const SHIPPED_SHARED_PATHS = [TEMPLATE_SHARED_PATH, EXAMPLE_APP_SHARED_PATH] as const;

const SCHEMA_DIRECTORY_PATH = "Infrastructure/Persistence/Schema/";

/** Every TypeScript file under `directory`, as a path relative to it. */
function typeScriptFilesUnder(directory: string, root: string = directory): readonly string[]
{
    return readdirSync(directory).flatMap((entry) =>
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            return typeScriptFilesUnder(fullPath, root);
        }

        return entry.endsWith(".ts") ? [relative(root, fullPath)] : [];
    });
}

describe("shipped shared base parity", () => {
    test.each([...SHARED_BASE_PATHS])("shared/%s is byte-identical in the template and the example-app — the base a new app extends cannot fork silently", (sharedBasePath) => {
        const [templateBase, exampleAppBase] = SHIPPED_SHARED_PATHS.map((sharedPath) => readShippedFile(`${sharedPath}${sharedBasePath}`));

        expect(exampleAppBase).toBe(templateBase);
    });

    test("every TypeScript file the template ships under shared/ is a base pinned above or named wiring — a new base joins the parity list", () => {
        // A base added to the template without a place in the list would
        // escape the parity check; so would one left behind by a rename.
        const templateFiles = typeScriptFilesUnder(resolveShippedPath(TEMPLATE_SHARED_PATH)).toSorted();

        expect(templateFiles).toEqual([...SHARED_BASE_PATHS, ...SHARED_WIRING_PATHS].toSorted());
    });

    test("both shipped repository bases extend the framework's own, forwarding every generic", () => {
        // The parity check alone would stay green if BOTH copies lost the
        // framework base together; this pins it surviving in each, with
        // the one import path it comes from.
        for (const sharedPath of SHIPPED_SHARED_PATHS)
        {
            const tableRepositoryBase = readShippedFile(`${sharedPath}Infrastructure/Persistence/TableRepository.ts`);
            const aggregateRepositoryBase = readShippedFile(`${sharedPath}Infrastructure/Persistence/AggregateRepository.ts`);

            expect(tableRepositoryBase).toContain("import { TableRepository as FrameworkTableRepository } from 'voltis/database';");
            expect(tableRepositoryBase).toContain("> extends FrameworkTableRepository<TableType, RowType>");
            expect(aggregateRepositoryBase).toContain("import { AggregateRepository as FrameworkAggregateRepository } from 'voltis/database';");
            expect(aggregateRepositoryBase).toContain("> extends FrameworkAggregateRepository<TableType, RootType, PartsType>");
        }
    });
});

describe("shipped schema directory parity", () => {
    test("both shipped trees keep shared/Infrastructure/Persistence/Schema/ present through an empty .gitkeep — the directory create:table targets exists before the first table is declared", () => {
        for (const sharedPath of SHIPPED_SHARED_PATHS)
        {
            const gitkeepPath = `${sharedPath}${SCHEMA_DIRECTORY_PATH}.gitkeep`;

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
        const shippedEntries = readdirSync(resolveShippedPath(`${TEMPLATE_SHARED_PATH}${SCHEMA_DIRECTORY_PATH}`))
            .filter((entry) => entry !== ".DS_Store");

        expect(shippedEntries).toEqual([".gitkeep"]);
    });
});
