import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendCount } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ProcessStreamCapture } from "@voltis/modules/Testing/Internal/Console/ProcessStreamCapture";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { Application } from "@voltis/modules/System/Application";

/**
 * The ORM through a genuinely booted application: a real
 * `Application.boot()` over the composed `live-app` fixture with the
 * Wiki module composed in, a real HTTP server, and the live database
 * underneath. The module is laid out as a userland module is — a
 * repository contract the module's service provider binds, action and
 * query handlers, an application service, a table repository its
 * controller uses directly, and console commands a route calls
 * in-process — so the container builds every request's graph from the
 * module's own source.
 *
 * What only this assembly shows: a request whose handler commits, an
 * edit form carrying its version from one request to the next, an
 * object a singleton kept from one request refused in the next, a
 * request body whose undeclared fields never reach the row it is spread
 * onto, a production 500 that tells its client nothing of the database,
 * and a command a route calls in-process keeping its own unit of work
 * while it shares the request's sticky routing and its refusal to
 * commit beside an open `beginTransaction()` handle.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "orm_wiring" });

/**
 * The Wiki module, with the shared bases it extends, composed in at the
 * paths its files are committed under.
 */
const WIKI_MODULE_FILES: readonly string[] = [
    "modules/Wiki/Application/Actions/RewritePage/RewritePageAction.ts",
    "modules/Wiki/Application/Actions/RewritePage/RewritePageHandler.ts",
    "modules/Wiki/Application/Actions/WritePage/WritePageAction.ts",
    "modules/Wiki/Application/Actions/WritePage/WritePageHandler.ts",
    "modules/Wiki/Application/Contracts/WikiPageRepositoryInterface.ts",
    "modules/Wiki/Application/DTOs/WikiPageView.ts",
    "modules/Wiki/Application/Queries/ShowPage/ShowPageHandler.ts",
    "modules/Wiki/Application/Queries/ShowPage/ShowPageQuery.ts",
    "modules/Wiki/Application/Services/RecentPages.ts",
    "modules/Wiki/Domain/Entities/WikiPage.ts",
    "modules/Wiki/Infrastructure/Persistence/Schema/WikiPagesTable.ts",
    "modules/Wiki/Infrastructure/Persistence/Schema/WikiRevisionsTable.ts",
    "modules/Wiki/Infrastructure/Persistence/WikiPageRepository.ts",
    "modules/Wiki/Infrastructure/Persistence/WikiRevisionRepository.ts",
    "modules/Wiki/Infrastructure/Providers/WikiServiceProvider.ts",
    "modules/Wiki/Interface/Commands/WritePageCommand.ts",
    "modules/Wiki/Interface/Commands/WritePageUnscopedCommand.ts",
    "modules/Wiki/Interface/Controllers/WikiController.ts",
    "modules/Wiki/Interface/Requests/WriteRevisionRequest.ts",
    "modules/Wiki/Interface/Routes/wiki.routes.ts",
    "modules/Wiki/WikiModule.ts",
    "shared/Application/Handlers/Handler.ts",
    "shared/Application/Services/Service.ts",
    "shared/Domain/AggregateRoot.ts",
    "shared/Infrastructure/Persistence/AggregateRepository.ts",
    "shared/Infrastructure/Persistence/TableRepository.ts",
];

function singleEntryConfig(applicationName: string): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: { primary: harness.connectionConfigEntry({ applicationName: applicationName }) },
    };
}

function splitEntryConfig(readApplicationName: string, writeApplicationName: string): DatabaseConfigShape
{
    return {
        default: "primary",
        bootCheck: "off",
        connections: {
            primary: {
                ...harness.connectionConfigEntry(),
                read: { applicationName: readApplicationName },
                write: { applicationName: writeApplicationName },
            },
        },
    };
}

/** The live app with the Wiki module composed in, booted and served. */
async function serveWikiApp(databaseConfig: DatabaseConfigShape, overrides: FixtureOverrides = {}): Promise<Application>
{
    return await LiveApp.serve(await LiveApp.compose(databaseConfig, {
        ...LiveApp.overridesAtTheirPaths(WIKI_MODULE_FILES),
        ...overrides,
    }));
}

/** A JSON request to the served app, answered as its status and the JSON it sent back. */
async function sendJson<BodyType>(
    application: Application,
    method: string,
    path: string,
    payload: Readonly<Record<string, unknown>> | null = null
): Promise<{ readonly status: number; readonly body: BodyType }>
{
    const response = await fetch(new URL(path, application.serverUrl), {
        method: method,
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
        ...(payload === null ? {} : { body: JSON.stringify(payload) }),
    });

    return { status: response.status, body: await response.json() as BodyType };
}

/** The pages and revisions the server holds, read on the harness's own connection. */
async function storedWiki(): Promise<{ readonly pages: readonly unknown[]; readonly revisions: readonly unknown[] }>
{
    const pages = await harness.adminExecute("select id, slug, body, version from voltis_live_orm_wiki_pages order by id");
    const revisions = await harness.adminExecute("select slug, note from voltis_live_orm_wiki_revisions order by id");

    return { pages: pages.rows, revisions: revisions.rows };
}

/**
 * The error-level records the booted app logged whose message, or
 * reported error, carries `phrase`.
 */
function errorRecordsCarrying(capturedLogs: CapturingTransport, phrase: string): readonly unknown[]
{
    return capturedLogs.records().filter((record) => record.level === LogLevel.ERROR
        && (record.message.includes(phrase) || String(record.context["error"] ?? "").includes(phrase)));
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_orm_wiki_pages (
            id bigint generated always as identity primary key,
            slug text not null unique,
            body text not null,
            version integer not null default 1
        );
        create table voltis_live_orm_wiki_revisions (
            id bigint generated always as identity primary key,
            slug text not null,
            note text not null,
            version integer not null default 1,
            created_at timestamptz(3) not null,
            updated_at timestamptz(3) not null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(
        "truncate voltis_live_orm_wiki_pages, voltis_live_orm_wiki_revisions restart identity"
    );
});

afterAll(async () => {
    await harness.stop();
});

describe("the ORM through a booted application against voltis_test", () => {
    LiveApp.installTeardown();

    describe("a request's unit of work", () => {
        liveTest("a request whose handler commits writes its page, and answers with the id the INSERT returned", async () => {
            const application = await serveWikiApp(singleEntryConfig("voltis-live-orm-commit"));

            const written = await sendJson<{ readonly id: number }>(application, "POST", "/wiki/pages", { slug: "home", body: "Welcome" });

            expect(written.status).toBe(201);
            expect((await storedWiki()).pages).toEqual([{ id: String(written.body.id), slug: "home", body: "Welcome", version: 1 }]);
        });

        liveTest("an edit form carries the version it showed: the save from it moves the version on, and a submit from the version it replaced is refused before any SQL", async () => {
            const application = await serveWikiApp(singleEntryConfig("voltis-live-orm-edit-form"));
            const written = await sendJson<{ readonly id: number }>(application, "POST", "/wiki/pages", { slug: "guide", body: "First draft" });
            const pagePath = `/wiki/pages/${written.body.id}`;

            // Two editors open the form, each seeing version 1.
            const shown = await sendJson<{ readonly version: string }>(application, "GET", pagePath);
            const saved = await sendJson(application, "PUT", pagePath, { body: "Second draft", version: shown.body.version });
            const staleSubmit = await sendJson(application, "PUT", pagePath, { body: "A rival draft", version: shown.body.version });

            expect(shown.body.version).toBe("1");
            expect(saved).toEqual({ status: 200, body: { version: "2" } });
            // The reason is expectVersion()'s, which refuses before the
            // commit runs; a stale UPDATE would answer update-affected-no-row.
            expect(staleSubmit).toEqual({
                status: 409,
                body: { code: "database-stale-entity", reason: "expected-version-mismatch" },
            });
            expect((await storedWiki()).pages).toEqual([{ id: String(written.body.id), slug: "guide", body: "Second draft", version: 2 }]);
        });

        liveTest("a page a singleton kept from the request that loaded it answers nothing to the next request: its first touch is refused with RequestOwnedObjectError, before the ORM is reached", async () => {
            const application = await serveWikiApp(singleEntryConfig("voltis-live-orm-cross-request"));
            const written = await sendJson<{ readonly id: number }>(application, "POST", "/wiki/pages", { slug: "news", body: "Kept" });

            // Showing the page has the RecentPages singleton keep it.
            await sendJson(application, "GET", `/wiki/pages/${written.body.id}`);

            const capturedLogs = LiveApp.captureLogger();
            const rewrite = await sendJson(application, "POST", "/wiki/recent/rewrite", { body: "Rewritten across requests" });

            // The page belongs to the request that loaded it, which has
            // ended: rewriting it reads and writes its fields, and the first
            // of those is refused — nothing of the page reaches this request.
            expect(rewrite.status).toBe(500);
            expect(errorRecordsCarrying(capturedLogs, "belongs to a request that has ended")).toHaveLength(1);
            expect((await storedWiki()).pages).toEqual([{ id: String(written.body.id), slug: "news", body: "Kept", version: 1 }]);
        });

        liveTest("a request body's fields its schema does not declare never land: the row takes the key its INSERT generated, its version's default and the commit's own times", async () => {
            const application = await serveWikiApp(singleEntryConfig("voltis-live-orm-mass-assignment"));

            // Every field a client might smuggle: an admin flag the table
            // lacks, and the key, the version and the times it holds.
            const written = await sendJson(application, "POST", "/wiki/revisions", {
                slug: "smuggled",
                note: "From the form",
                id: 999,
                isAdmin: true,
                version: 7,
                createdAt: "1999-01-01T00:00:00Z",
                updatedAt: "1999-01-01T00:00:00Z",
            });
            const stored = await harness.adminExecute(
                "select id, slug, note, version, created_at > now() - interval '1 minute' as created_now, "
                + "updated_at > now() - interval '1 minute' as updated_now from voltis_live_orm_wiki_revisions"
            );

            expect(written).toEqual({ status: 201, body: { written: true } });
            expect(stored.rows).toEqual([
                { id: "1", slug: "smuggled", note: "From the form", version: 1, created_now: true, updated_now: true },
            ]);
        });

        liveTest("a production 500 asked for as JSON names nothing of the database: no table, constraint, value or error class", async () => {
            const duplicatedSlug = "orm-wiring-duplicated-slug-sentinel";
            const application = await serveWikiApp(singleEntryConfig("voltis-live-orm-production"), {
                "config/app.ts": { copyFrom: LiveApp.overridePath("app-production.ts") },
            });

            await sendJson(application, "POST", "/wiki/pages", { slug: duplicatedSlug, body: "The first" });

            const capturedLogs = LiveApp.captureLogger();
            const response = await fetch(new URL("/wiki/pages", application.serverUrl), {
                method: "POST",
                headers: { "Accept": "application/json", "Content-Type": "application/json" },
                body: JSON.stringify({ slug: duplicatedSlug, body: "The second" }),
            });
            const responseText = await response.text();

            expect(response.status).toBe(500);
            expect(JSON.parse(responseText)).toEqual({ code: "internal_server_error", message: "500 Internal Server Error" });

            for (const detail of [duplicatedSlug, "voltis_live_orm_wiki_pages", "slug_key", "UniqueViolation", "database-unique-violation"])
            {
                expect(responseText).not.toContain(detail);
            }

            // The detail went to the log, where the app's operators read it.
            expect(errorRecordsCarrying(capturedLogs, "voltis_live_orm_wiki_pages_slug_key")).toHaveLength(1);
            expect((await storedWiki()).pages).toHaveLength(1);
        });
    });

    describe("a command a route calls in-process", () => {
        liveTest("keeps its own unit of work: its commit writes its page and none of the route's staged revision, which the route's own commit writes after", async () => {
            const application = await serveWikiApp(
                splitEntryConfig("voltis-live-orm-own-read", "voltis-live-orm-own-write")
            );

            const imported = await sendJson(application, "POST", "/wiki/imports", { slug: "imported", body: "From the command" });

            expect(imported).toEqual({ status: 200, body: { exitCode: 0, revisionsWhileCommandRan: 0 } });
            expect(await storedWiki()).toEqual({
                pages: [{ id: "1", slug: "imported", body: "From the command", version: 1 }],
                revisions: [{ slug: "imported", note: "imported" }],
            });
            // Nothing in the request had written when the command checked
            // for the slug, so that read ran on the read side.
            expect(await backendCount(harness, "voltis-live-orm-own-read")).toBe(1);
        });

        liveTest("shares the route's sticky routing: once the route has written, the command's read runs on the write side", async () => {
            const application = await serveWikiApp(
                splitEntryConfig("voltis-live-orm-sticky-read", "voltis-live-orm-sticky-write")
            );

            const imported = await sendJson(application, "POST", "/wiki/imports/after-revision", { slug: "sticky", body: "Read on the write side" });

            expect(imported).toEqual({ status: 200, body: { exitCode: 0 } });
            expect((await storedWiki()).pages).toHaveLength(1);
            expect(await backendCount(harness, "voltis-live-orm-sticky-read")).toBe(0);
        });

        liveTest("has its commit refused while the route holds a beginTransaction() handle on the same connection, its throw reported once and answered as its exit code", async () => {
            const application = await serveWikiApp(singleEntryConfig("voltis-live-orm-manual-handle"));
            const capturedLogs = LiveApp.captureLogger();

            const captured = await ProcessStreamCapture.during(() => sendJson(
                application,
                "POST",
                "/wiki/imports/in-transaction",
                { slug: "refused", body: "Beside a manual transaction" }
            ));

            const refusal = "An ORM write was requested while a beginTransaction() handle is open on connection 'primary'";

            expect(captured.result).toEqual({ status: 200, body: { exitCode: 1 } });
            expect(captured.stderr).toContain(`ManualTransactionOpenError: ${refusal}`);
            expect(errorRecordsCarrying(capturedLogs, refusal)).toHaveLength(1);
            expect(await storedWiki()).toEqual({ pages: [], revisions: [] });
        });

        liveTest("declaring runsInRequestScope = false runs outside any frame: its staging is refused with no-scope, its throw answered as its exit code, and nothing it tried reaches the route's unit of work", async () => {
            const application = await serveWikiApp(singleEntryConfig("voltis-live-orm-unscoped"));
            const capturedLogs = LiveApp.captureLogger();

            const captured = await ProcessStreamCapture.during(() => sendJson(
                application,
                "POST",
                "/wiki/imports/unscoped",
                { slug: "unscoped", body: "Outside any frame" }
            ));

            const refusal = "stage() needs the unit of work, which lives in a request scope, and no scope is active";

            expect(captured.result).toEqual({ status: 200, body: { exitCode: 1 } });
            expect(captured.stderr).toContain(`UnitOfWorkUnavailableError: ${refusal}`);
            expect(errorRecordsCarrying(capturedLogs, refusal)).toHaveLength(1);
            // The route's commit wrote its revision, and no page: the
            // command's staging never reached the route's unit of work.
            expect(await storedWiki()).toEqual({ pages: [], revisions: [{ slug: "unscoped", note: "imported" }] });
        });
    });
});
