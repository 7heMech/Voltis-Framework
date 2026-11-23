import { readFileSync } from "node:fs";

import { log } from "@voltis/modules/Logging/Helpers/log";
import { FrontEndDevelopmentServerOrigin } from "@voltis/modules/View/Assets/FrontEndDevelopmentServerOrigin";

/**
 * The file a running Vite development server writes its origin to, as
 * the server reads it.
 *
 * The Vite plugin writes the file when its server starts listening and
 * removes it when the server stops, so the file being there means "load
 * the front end from this address". It is read only in development: no
 * other environment builds one of these, so a hot file left on a
 * production host is never opened.
 *
 * The file is whatever is on disk, so it is never trusted: its bytes
 * must be UTF-8, and its text must be an origin and nothing more. A
 * file that is anything else is ignored, as if no development server
 * were running, and the reason is logged once.
 */
export class ViteHotFile
{
    public static readonly displayName: string = "ViteHotFile";

    private static readonly UTF8_DECODER: TextDecoder = new TextDecoder("utf-8", { fatal: true });

    /**
     * How long one reading of the file is used for, in milliseconds. A
     * page and its response's headers both ask for the origin, and a
     * busy development server asks many times a second, so the file is
     * opened at most once in this time. It is also the longest a page
     * can go on naming a development server that has just stopped.
     */
    private static readonly READING_LIFETIME_MS: number = 1_000;

    // More bytes than any origin has, so a file of some other kind put
    // at this path is refused before it is decoded.
    private static readonly MAXIMUM_BYTES: number = 2_048;

    private readonly absolutePath: string;

    // Null until the first reading. A reading of performance.now().
    private lastReadAtMs: number | null = null;
    private lastOrigin: string | null = null;

    // The problem the last warning named, so a file that stays invalid
    // is reported once and not at every reading.
    private lastReportedProblem: string | null = null;

    public constructor(absolutePath: string)
    {
        this.absolutePath = absolutePath;
    }

    /**
     * The origin of the running development server, such as
     * `http://localhost:5173`, or `null` when the file is not there or
     * does not hold an origin.
     */
    public frontEndDevelopmentServerOrigin(): string | null
    {
        const nowMs = performance.now();

        if (this.lastReadAtMs !== null && nowMs - this.lastReadAtMs < ViteHotFile.READING_LIFETIME_MS)
        {
            return this.lastOrigin;
        }

        this.lastOrigin = this.readOrigin();
        this.lastReadAtMs = nowMs;

        return this.lastOrigin;
    }

    private readOrigin(): string | null
    {
        let fileBytes: Buffer;

        try
        {
            fileBytes = readFileSync(this.absolutePath);
        }
        catch (readError)
        {
            if ((readError as NodeJS.ErrnoException).code === "ENOENT")
            {
                // No file is the ordinary case: no development server is
                // running. A problem reported for an earlier file no
                // longer stands, so the next invalid file is reported.
                this.lastReportedProblem = null;

                return null;
            }

            return this.ignoreFile(`the file could not be read (${String((readError as NodeJS.ErrnoException).code)})`);
        }

        if (fileBytes.byteLength > ViteHotFile.MAXIMUM_BYTES)
        {
            return this.ignoreFile("the file is larger than a server's address can be");
        }

        let fileText: string;

        try
        {
            fileText = ViteHotFile.UTF8_DECODER.decode(fileBytes);
        }
        catch
        {
            return this.ignoreFile("its content is not UTF-8 text");
        }

        const origin = fileText.trim();
        const problem = FrontEndDevelopmentServerOrigin.problemWith(origin);

        if (problem !== null)
        {
            return this.ignoreFile(`its content ${problem}`);
        }

        this.lastReportedProblem = null;

        return origin;
    }

    /**
     * Treat the file as absent, and say why in the log the first time
     * this problem is met. `problem` is a clause that names what is
     * wrong, such as "its content is not a URL". The file's text is
     * left out of the record, since it is not known to be an address,
     * or text at all. The one part of it a problem can name is the
     * origin a URL was read as, when the text is that origin written
     * another way, such as in capitals; an origin holds only the
     * characters a scheme, a host and a port can hold.
     */
    private ignoreFile(problem: string): null
    {
        if (problem !== this.lastReportedProblem)
        {
            this.lastReportedProblem = problem;

            log().channel("View").warn(
                "The Vite hot file was ignored, so pages load the built front end and not the development server: " +
                `${problem}. The Vite plugin writes this file itself when its server starts; ` +
                "delete the file and start the development server again.",
                { file: this.absolutePath }
            );
        }

        return null;
    }
}
