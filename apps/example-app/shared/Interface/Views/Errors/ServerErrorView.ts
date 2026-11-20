import type { ErrorViewProps } from 'voltis/http';
import { View, html } from 'voltis/view';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

/**
 * The page a browser is shown when a request fails with a 500. The
 * message it is given is the generic one, never the error's own, and
 * the request's id is what a visitor can quote so the failure can be
 * found in the logs. bootstrap/HttpKernel.ts maps it.
 */
export class ServerErrorView extends View<ErrorViewProps>
{
    public render(): View<object>
    {
        return new SiteLayout({
            title: 'Something went wrong',
            content: html`
                <h1>Something went wrong</h1>
                <p>The server could not answer this request. Please try again in a moment.</p>
                ${ this.props.requestId === null ? null : html`<p class="muted">If it keeps happening, quote request ${ this.props.requestId }.</p>` }
            `,
        });
    }
}
