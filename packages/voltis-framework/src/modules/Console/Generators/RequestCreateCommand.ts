import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { requestStub } from "@voltis/modules/Console/Generators/Stubs/requestStub";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:request` — scaffolds a `RequestValidation` form
 * request into `modules/<Module>/Interface/Requests/`.
 */
export class RequestCreateCommand extends Generator
{
    public static override readonly displayName: string = "RequestCreateCommand";

    public static readonly signature = defineSignature("create:request")
        .argument("name", { description: "The request name (e.g. CreateUserRequest)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a form request validation class.";

    protected artefactLabel(): string
    {
        return "Request";
    }

    protected classNameSuffix(): string
    {
        return "Request";
    }

    protected targetDirectory(): readonly string[]
    {
        return ["Interface", "Requests"];
    }

    protected stubTemplate(): string
    {
        return requestStub;
    }
}
