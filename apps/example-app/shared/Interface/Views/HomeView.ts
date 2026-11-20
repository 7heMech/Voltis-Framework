import { View, html } from 'voltis/view';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

/**
 * The example app's front page, rendered on the server. It points at
 * the two kinds of page the app has: the calendar, which is a Vue
 * application, and pages like this one, which are views.
 */
export class HomeView extends View
{
    public render(): View<object>
    {
        return new SiteLayout({
            title: 'Home',
            content: html`
                <h1>Voltis example app</h1>
                <p>
                    This page is a server-rendered view: a class whose <code>render()</code> returns
                    HTML, with every value escaped by the place it sits in.
                </p>
                <ul>
                    <li>
                        <a href="${ this.route('calendar.index') }">The calendar</a>,
                        a Vue application: its pages live in <code>modules/Calendar/resources/</code>
                        and read their data through <code>voltis/client</code>.
                    </li>
                    <li>
                        <a href="${ this.route('calendar.subscribe') }">Subscribe</a>,
                        a server-rendered form: a failed validation redirects back with the
                        messages and what was typed.
                    </li>
                    <li>
                        <a href="${ this.route('streaming.demo') }">Streaming</a>,
                        <a href="${ this.route('security.session') }">the session</a> and
                        <a href="${ this.url('/error-404-demo') }">an error page</a>,
                        three of the app's other demos.
                    </li>
                </ul>
            `,
        });
    }
}
