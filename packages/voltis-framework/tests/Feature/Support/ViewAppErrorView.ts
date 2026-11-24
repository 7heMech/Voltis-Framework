import type { ErrorViewProps } from "@voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import { View, html } from "@voltis/modules/View/main";
import type { Template } from "@voltis/modules/View/main";

/**
 * The error view `ViewAppFixture`'s HTTP kernel maps to every error
 * status. It lives here, beside the kernel that maps it, and not in the
 * composed app: the kernel is built in the test's own process, and a
 * class the test hands a kernel stays out of a composed tree.
 */
export class ViewAppErrorView extends View<ErrorViewProps>
{
    public static readonly displayName: string = "ViewAppErrorView";

    public render(): Template
    {
        return html`
            <!doctype html>
            <html lang="en">
                <head>
                    <title>Error ${ this.props.status }</title>
                </head>
                <body>
                    <h1>The view app's error page</h1>
                    <p>${ this.props.message }</p>
                    <footer>${ this.props.requestId ?? "no request id" }</footer>
                </body>
            </html>
        `;
    }
}
