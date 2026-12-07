import { View, html } from 'voltis/view';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

type SubscribeViewProps = {
    /** What the last redirect said, such as a thank-you, or `null`. */
    readonly notice: string | null;
};

/**
 * The subscribe form, rendered on the server. It posts to its own
 * address. When what was sent fails validation the framework redirects
 * the browser back here, and the form shows each field's messages with
 * errors() and what was typed with old().
 *
 * csrfInputField() writes the hidden field that carries the session's
 * CSRF token, which the web group's middleware checks when the form is
 * sent. A form sent after its session has ended comes back with a
 * message under `_token`, shown beside it. These helpers read the
 * session, so the form's routes are in the web group.
 */
export class SubscribeView extends View<SubscribeViewProps>
{
    public render(): SiteLayout
    {
        return new SiteLayout({
            title: 'Subscribe',
            content: html`
                <h1>Subscribe to calendar updates</h1>
                ${ this.props.notice === null ? null : html`<p class="notice">${ this.props.notice }</p>` }
                <p class="muted">
                    A demo of a server-rendered form: it stores nothing. Send it empty to see the
                    messages come back.
                </p>
                <form method="post" action="${ this.route('calendar.subscribe') }">
                    ${ this.csrfInputField() }
                    ${ this.errors('_token').map((message) => html`<p class="field-error">${ message }</p>`) }
                    <label class="field">
                        <span class="field-label">Name</span>
                        <input name="name" type="text" value="${ this.old('name') }" autocomplete="name">
                        ${ this.errors('name').map((message) => html`<p class="field-error">${ message }</p>`) }
                    </label>
                    <label class="field">
                        <span class="field-label">Email</span>
                        <input name="email" type="email" value="${ this.old('email') }" autocomplete="email">
                        ${ this.errors('email').map((message) => html`<p class="field-error">${ message }</p>`) }
                    </label>
                    <button class="button" type="submit">Subscribe</button>
                </form>
            `,
        });
    }
}
