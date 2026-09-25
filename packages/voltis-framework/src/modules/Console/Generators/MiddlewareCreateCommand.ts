import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { middlewareStub } from "@voltis/modules/Console/Generators/Stubs/middlewareStub";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:middleware` — scaffolds a middleware class into
 * `modules/<Module>/Interface/Middleware/`.
 */
export class MiddlewareCreateCommand extends Generator
{
    public static override readonly displayName: string = "MiddlewareCreateCommand";

    public static readonly signature = defineSignature("create:middleware")
        .argument("name", { description: "The middleware name (e.g. AuditMiddleware)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a middleware class.";

    protected artefactLabel(): string
    {
        return "Middleware";
    }

    protected classNameSuffix(): string
    {
        return "Middleware";
    }

    protected targetDirectory(): readonly string[]
    {
        return ["Interface", "Middleware"];
    }

    protected stubTemplate(): string
    {
        return middlewareStub;
    }
}
