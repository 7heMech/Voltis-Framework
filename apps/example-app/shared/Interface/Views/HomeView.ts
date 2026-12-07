import { ApplicationEnvironment, config } from 'voltis/config';
import { View, html } from 'voltis/view';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

/**
 * The example app's front page, rendered on the server. It points at
 * the two kinds of page the app has: the calendar and the users' pages,
 * which are a Vue application, and pages like this one, which are
 * views.
 */
export class HomeView extends View
{
    /** Whether the app runs in development, where its development-only demos answer. */
    private get isDevelopment(): boolean
    {
        return config<ApplicationEnvironment>('app.environment') === ApplicationEnvironment.DEVELOPMENT;
    }

    public render(): SiteLayout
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
                        <a href="${ this.route('users.pages.sign-up') }">Sign up</a>,
                        <a href="${ this.route('users.pages.sign-in') }">sign in</a> and
                        <a href="${ this.route('users.pages.profile') }">your profile</a>,
                        the Users module's pages: a Vue application, in <code>modules/Users/resources/</code>.
                        The profile page links on to the page only a verified address can see, the
                        activity stream, and, for an admin, the list of users.
                    </li>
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
                    ${ this.isDevelopment ? html`
                        <li>
                            <a href="${ this.route('calendar.mail-demo') }">Mail</a>,
                            the event reminder as it would be sent, with buttons that send it.
                            It answers only in development.
                        </li>
                    ` : null }
                </ul>
            `,
        });
    }
}
