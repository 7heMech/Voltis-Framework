import { readFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import type { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import { InstalledAppCheckError } from "./Errors/InstalledAppCheckError";

/**
 * What an app made from the starter answers once it is built and
 * served, with no database: the pages a browser opens, the data the
 * welcome page reads and the icon. The starter's pages and the routes
 * they read sit outside the web group, which starts a session, so
 * every one of them answers before the app has a database.
 *
 * - `/` and `/sign-in`, opened directly, answer `200` with the shell
 *   the Vue application starts in, and every file the shell links under
 *   `/build/`, which `bun run build` wrote, answers `200`.
 * - A page no route has answers `404` with the shell, from the fallback
 *   route, so the Vue router shows its not-found page.
 * - `/data/welcome` answers `200` with the app's name and environment.
 * - `/favicon.ico` answers `200` with the file in the app's `public/`.
 *
 * `checkAnswers()` throws `InstalledAppCheckError` at the first answer
 * that is not as it should be, saying what came back, with the end of
 * what the server wrote to its error stream.
 */
export class ServedStarterCheck
{
    public static readonly displayName: string = "ServedStarterCheck";

    /** The element the shell's Vue application mounts on, which marks an answer as the shell. */
    private static readonly SHELL_MOUNT_POINT: string = "<div id=\"app\"></div>";

    /** The `Accept` header a browser sends for a page. */
    private static readonly BROWSER_PAGE_ACCEPT: string = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

    private static readonly UNKNOWN_PAGE_PATH: string = "/a-page-no-route-answers";

    private static readonly BUILT_FILE_LINK_PATTERN: RegExp = /(?:href|src)="(\/build\/[^"]+)"/gu;

    /** How much of an answer's body, and of the server's error stream, a failure shows. */
    private static readonly SHOWN_TEXT_CHARACTERS: number = 2_000;

    public constructor(
        private readonly server: SubprocessApp,
        private readonly applicationRoot: string,
        private readonly applicationName: string
    )
    {
    }

    public async checkAnswers(): Promise<void>
    {
        const homeShell = await this.expectShell("/", 200);

        await this.expectBuiltFilesServed(homeShell);
        await this.expectShell("/sign-in", 200);
        await this.expectShell(ServedStarterCheck.UNKNOWN_PAGE_PATH, 404);
        await this.expectWelcomeData();
        await this.expectFavicon();
    }

    /** Requests `path` as a browser opens a page, and hands back the shell it answered with. */
    private async expectShell(path: string, expectedStatus: number): Promise<string>
    {
        const response = await this.request(path, ServedStarterCheck.BROWSER_PAGE_ACCEPT);
        const body = await response.text();
        const isHtml = (response.headers.get("content-type") ?? "").startsWith("text/html");
        const isShell = body.includes(ServedStarterCheck.SHELL_MOUNT_POINT) && body.includes(`<title>${this.applicationName}</title>`);

        if (response.status !== expectedStatus || isHtml === false || isShell === false)
        {
            throw this.unexpectedAnswer(path, `${expectedStatus} with the app's shell`, response, body);
        }

        return body;
    }

    /** Every file the shell links under `/build/` answers `200`, a script among them. */
    private async expectBuiltFilesServed(shell: string): Promise<void>
    {
        const builtFilePaths = [...shell.matchAll(ServedStarterCheck.BUILT_FILE_LINK_PATTERN)].map((link) => link[1] ?? "");

        if (builtFilePaths.some((builtFilePath) => builtFilePath.endsWith(".js")) === false)
        {
            throw new InstalledAppCheckError(
                `The shell links no script under /build/, so the files bun run build wrote are not loaded. The shell:\n${ServedStarterCheck.startOf(shell)}`
            );
        }

        for (const builtFilePath of builtFilePaths)
        {
            const response = await this.request(builtFilePath, "*/*");

            if (response.status !== 200)
            {
                throw this.unexpectedAnswer(builtFilePath, "200, as a file the shell links", response, await response.text());
            }
        }
    }

    private async expectWelcomeData(): Promise<void>
    {
        const path = "/data/welcome";
        const response = await this.request(path, "application/json");
        const body = await response.text();
        const expectedData = { applicationName: this.applicationName, environment: "production" };

        if (response.status !== 200 || ServedStarterCheck.isJsonEqualTo(body, expectedData) === false)
        {
            throw this.unexpectedAnswer(path, `200 with ${JSON.stringify(expectedData)}`, response, body);
        }
    }

    private async expectFavicon(): Promise<void>
    {
        const path = "/favicon.ico";
        const response = await this.request(path, "image/*");
        const servedIcon = new Uint8Array(await response.arrayBuffer());
        const iconInPublic = new Uint8Array(await readFile(joinPath(this.applicationRoot, "public", "favicon.ico")));

        if (response.status !== 200 || Bun.deepEquals(servedIcon, iconInPublic) === false)
        {
            throw this.unexpectedAnswer(path, "200 with the icon in the app's public/ folder", response, `${servedIcon.byteLength} bytes`);
        }
    }

    /** A redirect is not followed, so the status checked is the one the app answered with. */
    private async request(path: string, accept: string): Promise<Response>
    {
        return await this.server.fetch(path, { headers: { accept: accept }, redirect: "manual" });
    }

    private unexpectedAnswer(path: string, expectedAnswer: string, response: Response, body: string): InstalledAppCheckError
    {
        return new InstalledAppCheckError(
            `GET ${path} answered ${response.status} (${response.headers.get("content-type") ?? "no content type"}), ` +
            `where ${expectedAnswer} was expected. The answer began:\n${ServedStarterCheck.startOf(body)}\n` +
            `The server's error stream ended:\n${this.server.standardError.slice(-ServedStarterCheck.SHOWN_TEXT_CHARACTERS)}`
        );
    }

    /**
     * Whether `body` is JSON equal to `expectedData`. A body that is not
     * JSON is not the expected data, and the failure it leads to shows
     * the body.
     */
    private static isJsonEqualTo(body: string, expectedData: unknown): boolean
    {
        try
        {
            return Bun.deepEquals(JSON.parse(body), expectedData);
        }
        catch (parseFailure)
        {
            if (parseFailure instanceof SyntaxError)
            {
                return false;
            }

            throw parseFailure;
        }
    }

    private static startOf(text: string): string
    {
        return text.slice(0, ServedStarterCheck.SHOWN_TEXT_CHARACTERS);
    }
}
