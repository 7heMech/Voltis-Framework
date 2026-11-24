import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { SubscribeRequest } from '@modules/Calendar/Interface/Requests/SubscribeRequest';
import { SubscribeView } from '@modules/Calendar/Interface/Views/SubscribeView';
import { NoticeSession } from '@shared/Interface/Session/NoticeSession';

/**
 * The subscribe form: a server-rendered page and the route its form
 * posts to, at the same address. It shows a posted form's round trip
 * and stores nothing.
 */
export class SubscriptionControllerDefinition extends Controller
{
    public static readonly displayName: string = 'SubscriptionController';

    /** The form, with the notice the last redirect flashed, if any. */
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.view(SubscribeView, {
            notice: context.session.get(NoticeSession.status) ?? null,
        });
    }

    /**
     * The posted form. A failed validation throws, and for a form a
     * browser submitted the framework answers that with a redirect back
     * to the form, the messages and the input flashed for it to show. A
     * form that passes is answered with a redirect too, so a reload of
     * the page it lands on does not send the form again.
     */
    public async store(context: Context): Promise<HttpResponse>
    {
        const subscriber = await context.request.validate(SubscribeRequest);

        return context.redirect
            .with(NoticeSession.status, `Thanks, ${subscriber.name}. This demo stores nothing, so there is nothing to confirm.`)
            .route('calendar.subscribe');
    }
}

export const SubscriptionController = bindController(SubscriptionControllerDefinition);
