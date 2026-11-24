import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { ErrorViewClass } from "@voltis/modules/Http/ExceptionHandling/Types/ErrorViewClass";
import type { ErrorViewProps } from "@voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import { ErrorPageView } from "@voltis/modules/Http/ExceptionHandling/Views/ErrorPageView";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { ViewRenderContext } from "@voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { View } from "@voltis/modules/View/View";

/**
 * Renders the HTML page for an error: the view the application mapped to
 * the error's status, else the one it mapped to `default`, else the
 * framework's built-in page.
 *
 * An application's view is given only what the built-in page shows, so
 * it cannot show more of a failure than that page would. When it fails
 * to render, the built-in page is sent in its place, and the failure is
 * logged the first time each view class fails, so a broken error view
 * never costs a visitor the error page and never fills the log.
 */
export class ErrorPageRenderer
{
    public static readonly displayName: string = "ErrorPageRenderer";

    private readonly viewRenderer: ViewRenderer;
    private readonly errorViews: ErrorViewMap;

    // The view classes whose failure was already logged. Held by the
    // class itself, so it is bounded by the views an application maps.
    private readonly viewClassesLoggedAsFailing: WeakSet<ErrorViewClass> = new WeakSet();

    public constructor(viewRenderer: ViewRenderer, errorViews: ErrorViewMap)
    {
        this.viewRenderer = viewRenderer;
        this.errorViews = errorViews;
    }

    /**
     * The page for an error, as HTML. `renderContext` is the context the
     * page's views render with, which for a request's error page has no
     * session to read.
     */
    public render(props: ErrorViewProps, renderContext: ViewRenderContext): string
    {
        const mappedViewClass = this.errorViews.viewFor(props.status);

        if (mappedViewClass !== null)
        {
            const mappedPage = this.renderMappedView(mappedViewClass, props, renderContext);

            if (mappedPage.outcome === "rendered")
            {
                return mappedPage.html;
            }
        }

        return this.viewRenderer.renderWithContext(new ErrorPageView(props), renderContext);
    }

    private renderMappedView(
        viewClass: ErrorViewClass,
        props: ErrorViewProps,
        renderContext: ViewRenderContext
    ): { readonly outcome: "rendered"; readonly html: string } | { readonly outcome: "failed" }
    {
        try
        {
            // A view that takes no props ignores the argument.
            const errorView: unknown = new (viewClass as new (props: ErrorViewProps) => unknown)(props);

            if (View.isView(errorView) === false)
            {
                throw new TypeError("The class mapped to this status does not extend View.");
            }

            return { outcome: "rendered", html: this.viewRenderer.renderWithContext(errorView, renderContext) };
        }
        catch (renderFailure)
        {
            this.logFailureOnce(viewClass, props.status, renderFailure);

            return { outcome: "failed" };
        }
    }

    private logFailureOnce(viewClass: ErrorViewClass, status: number, renderFailure: unknown): void
    {
        if (this.viewClassesLoggedAsFailing.has(viewClass))
        {
            return;
        }

        this.viewClassesLoggedAsFailing.add(viewClass);

        log().channel("HTTP").error(
            "An error view failed to render, so the framework's built-in error page was sent in its place. An error " +
            "view is given the status, the message and the field errors, and has no session to read, so the form " +
            "helpers throw in it. This is logged once for each view class for the life of this server process, " +
            "until it restarts.",
            {
                view: readConstructorName(viewClass),
                status: status,
                error: ThrownValueDescriber.messageOf(renderFailure),
                stack: ThrownValueDescriber.stackOf(renderFailure),
            }
        );
    }
}
