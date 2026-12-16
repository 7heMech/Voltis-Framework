import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown by the `voltis()` Vite plugin when the browser's code imports
 * server code: a framework path other than `voltis/client`, a
 * `#voltis/` path, one of Bun's or Node's own modules, or a file only
 * the server reads, which is the app's configuration (`config/`, or a
 * module's `config/`), its environment (`env.schema.ts`, `.env` and
 * `.env.*`) or a file that starts it (`bootstrap/`, `main.ts`). Vite
 * reports it as it builds, and while the development server runs,
 * before anything of the import reaches the browser's bundle.
 *
 * `importerPath` is the file that holds the import, as a path from the
 * application's root, and `importedPath` the path it imports, as
 * written, or, for an alias Vite turned into a file's full path before
 * the check, that file's path from the application's root.
 */
export class ServerImportInBrowserCodeError extends ViewError
{
    public static override readonly displayName: string = "ServerImportInBrowserCodeError";

    public override readonly code = "view-server-import-in-browser-code" as const;

    public readonly importerPath: string;
    public readonly importedPath: string;

    public constructor(message: string, importerPath: string, importedPath: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "ServerImportInBrowserCodeError";
        this.importerPath = importerPath;
        this.importedPath = importedPath;
    }
}
