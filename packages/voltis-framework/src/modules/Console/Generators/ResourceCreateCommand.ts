import { InvalidGeneratorNameError } from "#voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { Generator } from "#voltis/modules/Console/Generators/Generator";
import { NamedTableDeclaration } from "#voltis/modules/Console/Generators/NamedTableDeclaration";
import { resourceForTableStub, resourceStub } from "#voltis/modules/Console/Generators/Stubs/resourceStub";
import type { ParsedArgumentValues } from "#voltis/modules/Console/Parsing/ParsedArgumentValues";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:resource` — scaffolds an API resource into
 * `modules/<Module>/Interface/Resources/`, the interface layer a
 * module's controllers return responses from. The file is
 * `<Name>Resource.ts`, extending `Resource` from `voltis/http`.
 * `--table` names the table whose rows it shapes, as `create:table` was
 * given it, and the stub then types its input as that table's row —
 * `--table=calendar-events` imports `calendarEvents`, out of the
 * module's `Schema/`, or the shared tree's when only that declares it
 * (`NamedTableDeclaration`) — and compiles once that declaration
 * exists; while it does not, the next steps lead with the
 * `create:table` command that writes it, and a declaration that is
 * there only under another casing than `--table` names it refuses the
 * run before anything is written. Without `--table`, the input is a
 * placeholder alias, named after the resource, for the type it shapes.
 */
export class ResourceCreateCommand extends Generator
{
    public static override readonly displayName: string = "ResourceCreateCommand";

    public static readonly signature = defineSignature("create:resource")
        .argument("name", { description: "The resource name in any separator style (CalendarEvent, CalendarEventResource, calendar-event)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .option("table", { shortcut: "t", description: "The table whose rows it shapes, as create:table was given it (tags, CalendarEvents)" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate an API resource under Interface/Resources/.";

    private static readonly CLASS_NAME_SUFFIX: string = "Resource";

    /** The suffix of the input's alias over a table's row: `CalendarEventResource` shapes a `CalendarEventRow`. */
    private static readonly ROW_TYPE_SUFFIX: string = "Row";

    /** Names the stub's input alias may not take: the identifiers its file already imports. */
    private static readonly REFUSED_INPUT_TYPE_NAMES: ReadonlySet<string> = new Set(["InferRow", "Resource"]);

    protected artefactLabel(): string
    {
        return "Resource";
    }

    protected classNameSuffix(): string
    {
        return ResourceCreateCommand.CLASS_NAME_SUFFIX;
    }

    protected targetDirectory(): readonly string[]
    {
        return ["Interface", "Resources"];
    }

    protected stubTemplate(rawInputValues: ParsedArgumentValues): string
    {
        return rawInputValues.table === undefined ? resourceStub : resourceForTableStub;
    }

    protected override assertUsableOptions(className: string, rawInputValues: ParsedArgumentValues): void
    {
        const inputType = ResourceCreateCommand.inputTypeOf(className, rawInputValues);

        if (ResourceCreateCommand.REFUSED_INPUT_TYPE_NAMES.has(inputType))
        {
            throw new InvalidGeneratorNameError(String(rawInputValues.name ?? ""), {
                guidance:
                    `The resource's input would be named ${inputType}, a name the generated file already imports. ` +
                    "Name the resource after what it shapes (e.g. 'CalendarEvent' becomes CalendarEventResource).",
            });
        }

        if (rawInputValues.table !== undefined)
        {
            NamedTableDeclaration.fromTableOption(rawInputValues.table);
        }
    }

    /**
     * Refuses the run when the declaration `--table` names is held in
     * the target's tree under another casing: the generated file imports
     * it, and a step would create it.
     */
    protected override assertUsableTarget(
        _className: string,
        targetModuleName: string | null,
        rawInputValues: ParsedArgumentValues
    ): void
    {
        if (rawInputValues.table !== undefined)
        {
            NamedTableDeclaration.fromTableOption(rawInputValues.table)
                .assertNotCasedOtherwise(this.context.basePath, targetModuleName);
        }
    }

    protected override stubTokens(
        className: string,
        targetModuleName: string | null,
        rawInputValues?: ParsedArgumentValues
    ): Readonly<Record<string, string>>
    {
        const tokens = {
            ...super.stubTokens(className, targetModuleName),
            inputType: ResourceCreateCommand.inputTypeOf(className, rawInputValues),
        };

        if (rawInputValues?.table === undefined)
        {
            return { ...tokens, inputParameter: "input" };
        }

        const declaration = NamedTableDeclaration.fromTableOption(rawInputValues.table);
        const declaringTree = declaration.declaringTreeFor(this.context.basePath, targetModuleName);

        return {
            ...tokens,
            inputParameter: "row",
            tableReference: declaration.exportName,
            // A module directory's name is not guaranteed to be quotable,
            // and it lands inside the import's single-quoted specifier.
            tableImportPath: Generator.escapeForSingleQuotedLiteral(declaration.importPathFrom(declaringTree)),
            tableName: declaration.sqlName,
        };
    }

    protected override nextStepsLead(): string
    {
        return "Next steps:";
    }

    protected override nextSteps(
        className: string,
        targetModuleName: string | null,
        rawInputValues: ParsedArgumentValues
    ): readonly string[]
    {
        return [
            ...this.inputSteps(className, targetModuleName, rawInputValues),
            "Name the fields a response carries in toJson(), where the generated file's TODO says",
            `Return it from a controller: context.response.json(${className}.make(value)), ` +
            `or ${className}.collection(values) for a list`,
        ];
    }

    /**
     * What the input needs first: replacing the placeholder alias,
     * without `--table`; with it, the `create:table` command while the
     * declaration is missing.
     */
    private inputSteps(className: string, targetModuleName: string | null, rawInputValues: ParsedArgumentValues): readonly string[]
    {
        if (rawInputValues.table === undefined)
        {
            return [`Replace the ${ResourceCreateCommand.inputTypeOf(className, rawInputValues)} TODO alias with the type it shapes`];
        }

        const declaration = NamedTableDeclaration.fromTableOption(rawInputValues.table);
        const declaringTree = declaration.declaringTreeFor(this.context.basePath, targetModuleName);

        if (declaration.existsIn(this.context.basePath, declaringTree))
        {
            return [];
        }

        return [`Create the declaration it shapes, which does not exist yet: ${declaration.createTableCommandFor(declaringTree)}`];
    }

    /**
     * The name of the type the resource shapes: `CalendarEventResource`
     * shapes a `CalendarEvent`, or with `--table` a `CalendarEventRow`.
     */
    private static inputTypeOf(className: string, rawInputValues: ParsedArgumentValues | undefined): string
    {
        const shapedName = className.slice(0, className.length - ResourceCreateCommand.CLASS_NAME_SUFFIX.length);

        return rawInputValues?.table === undefined ? shapedName : `${shapedName}${ResourceCreateCommand.ROW_TYPE_SUFFIX}`;
    }
}
