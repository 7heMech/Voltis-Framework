import { View, html } from 'voltis/view';
import type { MailPreviewFile } from 'voltis/mail';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

type MailDemoViewProps = {
    /** What the last redirect said, such as what became of a send, or `null`. */
    readonly notice: string | null;

    /** The mailer a send goes through: mail.default in config/mail.ts. */
    readonly mailerName: string;

    /** The queue connection a queued mail goes on. */
    readonly queueConnectionName: string;

    readonly from: string;
    readonly subject: string;
    readonly text: string | null;
    readonly files: readonly MailPreviewFile[];
};

/**
 * The mail demo's page: the event reminder as it would be sent, and a
 * form that sends it. The page only shows the mail. A mail goes out when
 * one of the form's two buttons is pressed, and at no other time.
 *
 * The email's HTML body is shown in a frame, from a route of its own.
 * An email is written with inline styles, which this app's content
 * security policy forbids on a page, so the frame's route answers with
 * a policy of its own that allows them there and nothing else.
 */
export class MailDemoView extends View<MailDemoViewProps>
{
    private static readonly BYTES_IN_A_KILOBYTE: number = 1024;

    public render(): SiteLayout
    {
        this.pushTo('head', html`
            <style>
                .mail-details {
                    display: grid;
                    grid-template-columns: max-content 1fr;
                    gap: 0.25rem 1rem;
                }

                .mail-details dt {
                    font-weight: 600;
                }

                .mail-details dd {
                    margin: 0;
                }

                .mail-frame {
                    display: block;
                    border: 1px solid #E2E8F0;
                    border-radius: 0.5rem;
                    background: #FFFFFF;
                }

                .mail-text {
                    padding: 1rem;
                    border: 1px solid #E2E8F0;
                    border-radius: 0.5rem;
                    background: #FFFFFF;
                    white-space: pre-wrap;
                }

                .button-row {
                    display: flex;
                    gap: 0.75rem;
                }
            </style>
        `);

        return new SiteLayout({
            title: 'Mail demo',
            content: html`
                <h1>Mail demo</h1>
                ${ this.props.notice === null ? null : html`<p class="notice">${ this.props.notice }</p>` }
                <p class="muted">
                    This page shows the event reminder as it would be sent. Nothing is sent until you
                    press one of the buttons below.
                </p>

                <h2>The mail</h2>
                <dl class="mail-details">
                    <dt>From</dt>
                    <dd>${ this.props.from }</dd>
                    <dt>Subject</dt>
                    <dd>${ this.props.subject }</dd>
                    <dt>Files</dt>
                    <dd>${ this.props.files.length === 0 ? 'None' : this.props.files.map((file) => html`<div>${ this.describeFile(file) }</div>`) }</dd>
                </dl>

                <h2>Its HTML body</h2>
                <iframe
                    class="mail-frame"
                    src="${ this.route('calendar.mail-demo.preview') }"
                    title="The email's HTML body"
                    width="100%"
                    height="420"
                    sandbox
                ></iframe>

                <h2>Its text body</h2>
                ${ this.props.text === null
                    ? html`<p class="muted">This mail has no text body.</p>`
                    : html`<pre class="mail-text">${ this.props.text }</pre>` }

                <h2>Send it</h2>
                <p class="muted">
                    It goes through the <code>${ this.props.mailerName }</code> mailer. The
                    <code>log</code> mailer writes the mail to the app's log and sends nothing.
                    A queued mail goes on the <code>${ this.props.queueConnectionName }</code> queue connection.
                </p>
                <form method="post" action="${ this.route('calendar.mail-demo.send') }">
                    ${ this.csrfInputField() }
                    ${ this.errors('_token').map((message) => html`<p class="field-error">${ message }</p>`) }
                    <label class="field">
                        <span class="field-label">Send it to</span>
                        <input name="to" type="email" value="${ this.old('to') }" autocomplete="email">
                        ${ this.errors('to').map((message) => html`<p class="field-error">${ message }</p>`) }
                    </label>
                    <div class="button-row">
                        <button class="button" type="submit" formaction="${ this.route('calendar.mail-demo.send') }">Send now</button>
                        <button class="button" type="submit" formaction="${ this.route('calendar.mail-demo.queue') }">Queue it</button>
                    </div>
                </form>
            `,
        });
    }

    /** One file as the page lists it: its name, its type, its size, and whether the body shows it in place. */
    private describeFile(file: MailPreviewFile): string
    {
        const size = file.sizeInBytes < MailDemoView.BYTES_IN_A_KILOBYTE
            ? `${ file.sizeInBytes } bytes`
            : `${ (file.sizeInBytes / MailDemoView.BYTES_IN_A_KILOBYTE).toFixed(1) } KB`;

        return `${ file.name } (${ file.mediaType }, ${ size }${ file.isEmbedded ? ', embedded in the body' : ', attached' })`;
    }
}
