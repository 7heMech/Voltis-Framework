import type { ErrorViewProps } from 'voltis/http';
import { View, html } from 'voltis/view';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

/**
 * The page a browser is shown for a 404 the server answers itself: an
 * address with no route that the fallback route does not take, and a
 * NotFoundException no handler claimed. bootstrap/HttpKernel.ts maps it.
 *
 * An error view is given what the built-in page shows and has no
 * session to read. If it fails to render, the built-in page is shown.
 */
export class NotFoundView extends View<ErrorViewProps>
{
    public render(): View<object>
    {
        return new SiteLayout({
            title: 'Not found',
            content: html`
                <h1>Page not found</h1>
                <p>${ this.props.message }</p>
                <p><a href="${ this.route('home') }">Back to the front page</a></p>
                ${ this.props.requestId === null ? null : html`<p class="muted">Request ${ this.props.requestId }</p>` }
            `,
        });
    }
}
