import type { ElementNamespace } from "@voltis/modules/View/Enums/ElementNamespace";
import type { IntegrationPoint } from "@voltis/modules/View/Enums/IntegrationPoint";
import type { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import { TemplateCompiler } from "@voltis/modules/View/Rendering/TemplateCompiler";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";

/**
 * What the template compiler's suites ask of it again and again: the
 * reason it refuses a template for, and the markup context of a slot
 * that sits directly inside a given element. Each suite compiles under
 * a view name of its own, which a refusal's message names.
 */
export class TemplateCompilation
{
    public static readonly displayName: string = "TemplateCompilation";

    /**
     * The reason the compiler refuses `strings` for, read off its
     * `TemplatePositionError`, or `"accepted"` when it compiles. Any
     * other error the compiler throws is passed on, so a case never
     * reads one as a refusal.
     */
    public static refusalReasonOf(
        strings: TemplateStringsArray,
        origin: string,
        context: MarkupContext = MarkupContexts.PAGE
    ): TemplatePositionReason | "accepted"
    {
        try
        {
            TemplateCompiler.compile(strings, origin, context);
        }
        catch (compileError)
        {
            if (compileError instanceof TemplatePositionError)
            {
                return compileError.reason;
            }

            throw compileError;
        }

        return "accepted";
    }

    /** The markup context of a slot directly inside the element `name`, in `namespace`, and inside a noscript when `insideNoscript` is set. */
    public static enclosedBy(
        name: string,
        namespace: ElementNamespace,
        integrationPoint: IntegrationPoint,
        insideNoscript: boolean = false
    ): MarkupContext
    {
        return { enclosingElement: { name: name, namespace: namespace, integrationPoint: integrationPoint }, insideNoscript: insideNoscript };
    }
}
