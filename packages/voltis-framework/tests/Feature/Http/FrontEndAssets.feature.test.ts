import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { AssetManifestInvalidError } from "#voltis/modules/View/Errors/AssetManifestInvalidError";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FrontEndBuildFiles } from "#voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { ViewAppFixture } from "../Support/ViewAppFixture";

/**
 * A page's front-end entry, loaded through `assets()` by a real
 * application over a socket: the views scenario's `/assets-page`
 * (`ViewAppFixture`), whose view loads `shared/resources/main.ts`.
 *
 * What is pinned here is what only a real boot and a real server show:
 * the build's manifest read as the server starts, so a manifest that
 * cannot be used stops the server and never a command; the environment
 * deciding, through the app's config, whether a Vite development server
 * is ever used; and the policy header and the tags agreeing on one
 * response. How the tags are written is pinned in the View module.
 */

const ENTRY = "shared/resources/main.ts";
const DEVELOPMENT_SERVER = "http://localhost:5173";

const MANIFEST = {
    [ENTRY]: { file: "assets/main-4f2a.js", isEntry: true, css: ["assets/main-9c1d.css"] },
};

/** The nonce a response's policy header names, read from `script-src`. */
function policyNonceOf(response: Response): string | null
{
    return /script-src [^;]*'nonce-([^']+)'/u.exec(response.headers.get("Content-Security-Policy") ?? "")?.[1] ?? null;
}

/** The tags a page holds, one per line, read from between its `<title>` and the end of its `<head>`. */
function headTagsOf(page: string): readonly string[]
{
    const head = /<\/title>([\s\S]*?)<\/head>/u.exec(page)?.[1] ?? "";

    return head.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

/** Writes the entry's source file, which a development server compiles as the browser asks for it. */
function writeEntrySource(root: string): void
{
    mkdirSync(joinPath(root, "shared/resources"), { recursive: true });
    writeFileSync(joinPath(root, ENTRY), "export {};\n", "utf-8");
}

describe("front-end assets served over a socket (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    test("a page served from a build loads its entry's built files, each tag carrying the nonce its policy header names", async () =>
    {
        const root = await ViewAppFixture.compose();

        new FrontEndBuildFiles(root).writeManifest(MANIFEST);

        const app = await FeatureApp.serve(root, { kernels: ViewAppFixture.kernels() });
        const response = await app.fetch("/assets-page");
        const nonce = policyNonceOf(response);

        expect(response.status).toBe(200);
        expect(nonce).not.toBeNull();
        expect(headTagsOf(await response.text())).toEqual([
            `<meta property="csp-nonce" nonce="${nonce}">`,
            `<link rel="stylesheet" href="/build/assets/main-9c1d.css" nonce="${nonce}">`,
            `<script type="module" src="/build/assets/main-4f2a.js" nonce="${nonce}"></script>`,
        ]);
        expect(response.headers.get("Content-Security-Policy")).not.toContain(DEVELOPMENT_SERVER);
    });

    describe("a manifest that cannot be used", () =>
    {
        test("stops the server as it starts, so it never listens, with the manifest's own error", async () =>
        {
            const root = await ViewAppFixture.compose();

            new FrontEndBuildFiles(root).writeManifestText("{ this is not JSON");

            const booted = await FeatureApp.boot(root, { kernels: ViewAppFixture.kernels() });
            const failure = await FailureCapture.rejection(async () => booted.app.run(), AssetManifestInvalidError);

            expect(failure.code).toBe("view-asset-manifest-invalid");
            expect(failure.message).toContain("cannot be used: it is not JSON");
            expect(() => booted.app.serverUrl).toThrow("Cannot read the server URL before the application has booted and run.");
        });

        test("does not stop a boot that serves nothing, as a command's does: nothing reads the manifest until a server starts", async () =>
        {
            const root = await ViewAppFixture.compose();

            new FrontEndBuildFiles(root).writeManifestText("{ this is not JSON");

            await expect(FeatureApp.boot(root, { kernels: ViewAppFixture.kernels() })).resolves.toBeInstanceOf(FeatureApp);
        });
    });

    test("outside development a Vite hot file is ignored: the page loads the build, and the policy is not widened", async () =>
    {
        const root = await ViewAppFixture.compose(ViewAppFixture.withAppConfig("app-production.ts"));

        new FrontEndBuildFiles(root).writeManifest(MANIFEST).writeHotFile(DEVELOPMENT_SERVER);
        writeEntrySource(root);

        const app = await FeatureApp.serve(root, { kernels: ViewAppFixture.kernels() });
        const response = await app.fetch("/assets-page");
        const page = await response.text();

        expect(page).toContain("<script type=\"module\" src=\"/build/assets/main-4f2a.js\"");
        expect(page).not.toContain(DEVELOPMENT_SERVER);
        expect(response.headers.get("Content-Security-Policy")).not.toContain(DEVELOPMENT_SERVER);
    });

    test("in development, with a Vite development server running, the tags load from it and the policy is widened to reach it", async () =>
    {
        const root = await ViewAppFixture.compose();

        new FrontEndBuildFiles(root).writeHotFile(DEVELOPMENT_SERVER);
        writeEntrySource(root);

        const app = await FeatureApp.serve(root, { kernels: ViewAppFixture.kernels() });
        const response = await app.fetch("/assets-page");
        const nonce = policyNonceOf(response);
        const policy = response.headers.get("Content-Security-Policy") ?? "";

        expect(headTagsOf(await response.text())).toEqual([
            `<meta property="csp-nonce" nonce="${nonce}">`,
            `<script type="module" src="${DEVELOPMENT_SERVER}/@vite/client" nonce="${nonce}"></script>`,
            `<script type="module" src="${DEVELOPMENT_SERVER}/${ENTRY}" nonce="${nonce}"></script>`,
        ]);
        expect(policy).toContain(`script-src 'self' 'nonce-${nonce}' ${DEVELOPMENT_SERVER};`);
        expect(policy).toContain(`connect-src 'self' ${DEVELOPMENT_SERVER} ws://localhost:5173;`);
    });
});
