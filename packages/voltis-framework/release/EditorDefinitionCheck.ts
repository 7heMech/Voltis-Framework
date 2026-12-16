import { readFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { TypeScriptLanguageServerClient } from "#voltis/modules/Testing/Internal/TypeScript/TypeScriptLanguageServerClient";
import type { EditorDefinitionCheckResult } from "./Types/EditorDefinitionCheckResult";

/**
 * What an editor opened on an app made from the template shows, with
 * the framework installed: "go to definition" on `Controller`, which
 * the starter's controller imports from `voltis/http`, leads to the
 * framework's source file in the installed package, and the editor
 * reports no type errors in that file.
 *
 * An app's type-check reads the package's declaration files, while an
 * editor follows their maps to the source. A map that names a file the
 * package does not hold, or source that does not type-check where it is
 * installed, passes every command-line check and still fails here.
 *
 * It runs TypeScript's language server through
 * `TypeScriptLanguageServerClient`, and stops it before it returns. The
 * release tests run it over an app laid out by hand, and
 * `bun run check:release` over one `create-voltis` made.
 */
export class EditorDefinitionCheck
{
    public static readonly displayName: string = "EditorDefinitionCheck";

    /** The starter's controller, as a path from the app's root. */
    private static readonly CONTROLLER_FILE: string = "modules/Welcome/Interface/Controllers/WelcomeController.ts";

    /** The line of the controller that imports `Controller`, found by its module, written as the template writes it. */
    private static readonly IMPORT_FROM: string = "from 'voltis/http'";

    private static readonly IMPORTED_NAME: string = "Controller";

    /**
     * `applicationRoot` is the app's folder, and `installedFrameworkPath`
     * the folder its `voltis` package resolves to, as a real path.
     */
    public constructor(
        private readonly applicationRoot: string,
        private readonly installedFrameworkPath: string
    )
    {
    }

    public async check(): Promise<EditorDefinitionCheckResult>
    {
        const controllerFile = joinPath(this.applicationRoot, EditorDefinitionCheck.CONTROLLER_FILE);
        const controllerLines = (await readFile(controllerFile, "utf-8")).split("\n");
        const importLineIndex = controllerLines.findIndex((line) => line.includes(EditorDefinitionCheck.IMPORT_FROM));

        if (importLineIndex === -1)
        {
            return this.failed(`${EditorDefinitionCheck.CONTROLLER_FILE} has no line that imports ${EditorDefinitionCheck.IMPORT_FROM}, so there was nothing to follow.`);
        }

        // Counted from 1, as an editor shows a column.
        const importedNameColumn = (controllerLines[importLineIndex] ?? "").indexOf(EditorDefinitionCheck.IMPORTED_NAME) + 1;

        if (importedNameColumn === 0)
        {
            return this.failed(`The line of ${EditorDefinitionCheck.CONTROLLER_FILE} that imports ${EditorDefinitionCheck.IMPORT_FROM} does not name ${EditorDefinitionCheck.IMPORTED_NAME}.`);
        }

        const editor = TypeScriptLanguageServerClient.start(this.applicationRoot);

        try
        {
            return await this.followDefinition(editor, controllerFile, importLineIndex + 1, importedNameColumn);
        }
        finally
        {
            await editor.stop();
        }
    }

    private async followDefinition(
        editor: TypeScriptLanguageServerClient,
        controllerFile: string,
        line: number,
        column: number
    ): Promise<EditorDefinitionCheckResult>
    {
        const definitionFiles = await editor.definitionFilesAt(controllerFile, line, column);
        const definitionFile = definitionFiles[0];
        const installedSourcePath = joinPath(this.installedFrameworkPath, "src") + "/";

        if (definitionFiles.length !== 1 || definitionFile === undefined)
        {
            return this.failed(`"Go to definition" on ${EditorDefinitionCheck.IMPORTED_NAME} led to ${definitionFiles.length} files, where one was expected: ${JSON.stringify(definitionFiles)}.`);
        }

        if (definitionFile.startsWith(installedSourcePath) === false || definitionFile.endsWith(`/${EditorDefinitionCheck.IMPORTED_NAME}.ts`) === false)
        {
            return this.failed(`"Go to definition" on ${EditorDefinitionCheck.IMPORTED_NAME} led to ${definitionFile}, not to its source file under ${installedSourcePath}.`);
        }

        const typeErrors = await editor.typeErrorsIn(definitionFile);

        if (typeErrors.length > 0)
        {
            return this.failed(`The editor shows type errors in ${definitionFile}:\n${typeErrors.join("\n")}`);
        }

        return { outcome: "passed" };
    }

    private failed(reason: string): EditorDefinitionCheckResult
    {
        return { outcome: "failed", reason: reason };
    }
}
