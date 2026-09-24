import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { controllerStub } from "@voltis/modules/Console/Generators/Stubs/controllerStub";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:controller` — scaffolds a controller into
 * `modules/<Module>/Interface/Controllers/` using the canonical
 * definition-class + `bindController` shape.
 */
export class ControllerCreateCommand extends Generator
{
    public static override readonly displayName: string = "ControllerCreateCommand";

    public static readonly signature = defineSignature("create:controller")
        .argument("name", { description: "The controller name (e.g. LinkController)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a controller.";

    protected artefactLabel(): string
    {
        return "Controller";
    }

    protected classNameSuffix(): string
    {
        return "Controller";
    }

    protected targetDirectory(): readonly string[]
    {
        return ["Interface", "Controllers"];
    }

    protected stubTemplate(): string
    {
        return controllerStub;
    }

    /** The route step is an instruction, not a shell command. */
    protected override nextStepsLead(): string
    {
        return "Next steps:";
    }

    protected override nextSteps(className: string, targetModuleName: string | null): readonly string[]
    {
        if (targetModuleName === null)
        {
            return [];
        }

        return [`Register a route for ${className} in modules/${targetModuleName}/Interface/Routes/`];
    }
}
