import { RenderKind } from "#voltis/modules/View/Enums/RenderKind";
import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown while a view renders when a view of one kind is met in a render
 * of the other: a page's `View` placed in an email, or a `MailView`
 * placed in a page.
 *
 * The two kinds read different things. A page's view reads the request,
 * its session and the front-end build; a mail view builds full URLs and
 * carries files inside the email. Rendered in the other kind's render, a
 * view's helpers would have nothing to read, so the mix is refused where
 * it is made, by name.
 */
export class ViewKindMismatchError extends ViewError
{
    public static override readonly displayName: string = "ViewKindMismatchError";

    public override readonly code = "view-kind-mismatch" as const;

    public readonly viewName: string;

    public readonly viewKind: RenderKind;

    public readonly renderKind: RenderKind;

    public constructor(viewName: string, viewKind: RenderKind, renderKind: RenderKind, options?: { cause?: unknown })
    {
        super(ViewKindMismatchError.describe(viewName, viewKind), options);
        this.name = "ViewKindMismatchError";
        this.viewName = viewName;
        this.viewKind = viewKind;
        this.renderKind = renderKind;
    }

    private static describe(viewName: string, viewKind: RenderKind): string
    {
        if (viewKind === RenderKind.Mail)
        {
            return `The mail view '${viewName}' cannot be rendered in a page: it reads what the render of an email ` +
                "gives it. Send it from a mail class, or write this part of the page as a View.";
        }

        return `The view '${viewName}' cannot be rendered in an email: its helpers read a request, and an email has ` +
            "none. Write this part of the email as a MailView.";
    }
}
