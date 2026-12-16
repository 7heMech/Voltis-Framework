import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown by the `voltis()` Vite plugin when a file the build is about to
 * write for the browser holds a file only the server reads: the app's
 * configuration (`config/`, or a module's `config/`), its environment
 * (`env.schema.ts`, `.env` and `.env.*`) or a file that starts it
 * (`bootstrap/`, `main.ts`). It is the build's last check, made on what
 * the build is about to write, so it catches such a file however Vite
 * brought it in, including by a way the plugin does not check as the
 * file is resolved. Nothing is written.
 *
 * `filePath` is the server-only file, as a path from the application's
 * root, and `outputFileName` the file of the build that held it, as a
 * path from the build's folder.
 */
export class ServerFileInBrowserBuildError extends ViewError
{
    public static override readonly displayName: string = "ServerFileInBrowserBuildError";

    public override readonly code = "view-server-file-in-browser-build" as const;

    public readonly filePath: string;
    public readonly outputFileName: string;

    public constructor(message: string, filePath: string, outputFileName: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "ServerFileInBrowserBuildError";
        this.filePath = filePath;
        this.outputFileName = outputFileName;
    }
}
