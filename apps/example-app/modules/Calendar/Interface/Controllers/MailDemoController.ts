import { ApplicationEnvironment, config } from 'voltis/config';
import { Context, Controller, HttpResponse, NotFoundException, bindController } from 'voltis/http';
import { MailError, MailManager } from 'voltis/mail';
import type { MailPreview } from 'voltis/mail';
import { EventReminderMail } from '@modules/Calendar/Application/Mail/EventReminderMail';
import { SendDemoMailRequest } from '@modules/Calendar/Interface/Requests/SendDemoMailRequest';
import { MailDemoView } from '@modules/Calendar/Interface/Views/MailDemoView';
import { NoticeSession } from '@shared/Interface/Session/NoticeSession';

/**
 * The mail demo: a page that shows the event reminder as it would be
 * sent, and sends it only when one of the page's buttons is pressed.
 * Opening the page, or reloading it, sends nothing.
 *
 * Every action answers only under APP_ENV=development. The page takes no
 * login and no rate limit, so anywhere else it would let anybody make
 * the app send mail.
 */
export class MailDemoControllerDefinition extends Controller
{
    public static readonly displayName: string = 'MailDemoController';

    /** Who the previewed mail is addressed to. A preview is sent to nobody. */
    private static readonly PREVIEW_RECIPIENT: string = 'ada@example.com';

    private static readonly DEMO_EVENT = {
        eventId: '42',
        title: 'Design review',
        minutesUntilStart: 45,
    };

    /**
     * The content security policy of the frame the email's HTML is shown
     * in: the inline styles an email is written with and the images it
     * carries, and nothing else. No script runs and nothing is loaded
     * from anywhere. The app's own policy, in config/http.ts, forbids
     * inline styles, which is why the email is shown in a frame of its
     * own and never written into the page.
     */
    private static readonly PREVIEW_FRAME_POLICY: string = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

    public constructor(private readonly mail: MailManager)
    {
        super();
    }

    /** The page: what the mail holds, and the form that sends it. */
    public async show(context: Context): Promise<HttpResponse>
    {
        MailDemoControllerDefinition.requireDevelopment();

        const preview = await this.previewOfDemoMail();

        return context.response.view(MailDemoView, {
            notice: context.session.get(NoticeSession.status) ?? null,
            mailerName: config.getOrFail<string>('mail.default'),
            queueConnectionName: config<string | null>('mail.queue.connection', null) ?? config.getOrFail<string>('queue.default'),
            from: preview.from.name === null ? preview.from.address : `${ preview.from.name } <${ preview.from.address }>`,
            subject: preview.subject,
            text: preview.text,
            files: preview.files,
        });
    }

    /** The email's HTML body alone, as the document the page's frame shows. */
    public async previewFrame(context: Context): Promise<HttpResponse>
    {
        MailDemoControllerDefinition.requireDevelopment();

        const preview = await this.previewOfDemoMail();

        return context.response
            .html(preview.html ?? '')
            .setHeader('Content-Security-Policy', MailDemoControllerDefinition.PREVIEW_FRAME_POLICY);
    }

    /** Sends the mail now, and redirects back with what the mail server made of it. */
    public async sendNow(context: Context): Promise<HttpResponse>
    {
        MailDemoControllerDefinition.requireDevelopment();

        const input = await context.request.validate(SendDemoMailRequest);
        let notice: string;

        try
        {
            const sentMail = await this.mail.to(input.to).send(EventReminderMail, MailDemoControllerDefinition.DEMO_EVENT);

            notice = `Sent to ${ sentMail.accepted.join(', ') }. Its message id is ${ sentMail.messageId }.`;
        }
        catch (sendFailure)
        {
            notice = `Not sent: ${ MailDemoControllerDefinition.messageOfMailFailure(sendFailure) }`;
        }

        return context.redirect.with(NoticeSession.status, notice).route('calendar.mail-demo');
    }

    /**
     * Queues the mail, and redirects back. Under the sync queue
     * connection the mail is sent before this returns, so a failure
     * shows here. Under the database connection a worker sends it later.
     */
    public async queueForLater(context: Context): Promise<HttpResponse>
    {
        MailDemoControllerDefinition.requireDevelopment();

        const input = await context.request.validate(SendDemoMailRequest);
        let notice: string;

        try
        {
            await this.mail.to(input.to).queue(EventReminderMail, MailDemoControllerDefinition.DEMO_EVENT);

            notice = `Queued for ${ input.to }. A queue worker sends it, unless the queue connection is sync, which has sent it already.`;
        }
        catch (queueFailure)
        {
            notice = `Not queued: ${ MailDemoControllerDefinition.messageOfMailFailure(queueFailure) }`;
        }

        return context.redirect.with(NoticeSession.status, notice).route('calendar.mail-demo');
    }

    private async previewOfDemoMail(): Promise<MailPreview>
    {
        return await this.mail
            .to(MailDemoControllerDefinition.PREVIEW_RECIPIENT)
            .preview(EventReminderMail, MailDemoControllerDefinition.DEMO_EVENT);
    }

    /**
     * A mail failure's own message, to show on the page. Anything that
     * is not one of the mail module's errors is a fault in the app, so
     * it is thrown on to the app's error page.
     */
    private static messageOfMailFailure(failure: unknown): string
    {
        if (failure instanceof MailError)
        {
            return failure.message;
        }

        throw failure;
    }

    private static requireDevelopment(): void
    {
        if (config<ApplicationEnvironment>('app.environment') !== ApplicationEnvironment.DEVELOPMENT)
        {
            throw new NotFoundException();
        }
    }
}

export const MailDemoController = bindController(MailDemoControllerDefinition);
