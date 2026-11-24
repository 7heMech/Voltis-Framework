import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown when the template compiler is in a place in the HTML that one of
 * its steps has no rule for.
 *
 * It marks a fault in the framework, never in a template. Every place the
 * compiler can be in has a rule, and the type checker refuses a build in
 * which one does not, so this is the refusal of last resort: a template is
 * never compiled past a place the compiler does not understand.
 */
export class UnhandledTemplateStateError extends ViewError
{
    public static override readonly displayName: string = "UnhandledTemplateStateError";

    public override readonly code = "view-unhandled-template-state" as const;

    public readonly state: string;

    public readonly origin: string;

    public constructor(state: string, origin: string, options?: { cause?: unknown })
    {
        super(
            `The template compiler has no rule for the place "${state}", reached in ${origin}. ` +
            "This is a fault in the framework, not in the template.",
            options
        );
        this.name = "UnhandledTemplateStateError";
        this.state = state;
        this.origin = origin;
    }
}
