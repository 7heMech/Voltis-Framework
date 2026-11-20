import { Context, Controller, HttpResponse, HttpStatus, bindController } from 'voltis/http';
import { config } from 'voltis/config';
import { db } from 'voltis/database';
import { Duration } from 'voltis/datetime';
import type { IanaTimeZone } from 'voltis/datetime';
import { v } from 'voltis/validation';

import { CreateEventAction } from '@modules/Calendar/Application/Actions/CreateEvent/CreateEventAction';
import { CreateEventHandler } from '@modules/Calendar/Application/Actions/CreateEvent/CreateEventHandler';
import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';
import { SyncCalendarJob } from '@modules/Calendar/Application/Jobs/SyncCalendarJob';
import { calendarEventsCreateStatement } from '@modules/Calendar/Infrastructure/Persistence/Schema/CalendarEventsTable';
import { CalendarControllerExceptionHandler } from '@modules/Calendar/Interface/Controllers/Exceptions/CalendarControllerExceptionHandler';
import { CreateEventRequest } from '@modules/Calendar/Interface/Requests/CreateEventRequest';
import { CalendarEventResource } from '@modules/Calendar/Interface/Resources/CalendarEventResource';
import type {
    CalendarEventListJson,
    CreatedCalendarEventJson,
} from '@modules/Calendar/Interface/Resources/CalendarEventJson';
import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';
import { AppShellView } from '@shared/Interface/Views/AppShellView';

export class CalendarControllerDefinition extends Controller
{
    public static readonly displayName: string = 'CalendarController';

    protected static override exceptionHandler = CalendarControllerExceptionHandler;

    private readonly getEventsHandler: GetEventsHandler;
    private readonly createEventHandler: CreateEventHandler;

    public constructor(getEventsHandler: GetEventsHandler, createEventHandler: CreateEventHandler)
    {
        super();
        this.getEventsHandler = getEventsHandler;
        this.createEventHandler = createEventHandler;
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const events = await this.getEventsHandler.handle({});

        // `maxEventsPerPage` is exposed in the response so the e2e build
        // smoke test can prove the validated config tree survives
        // minification — the value is contributed by `CalendarModule.config()`
        // and read here via the global `config()` helper.
        const maxEventsPerPage = config<number>('calendar.maxEventsPerPage', 100);

        const eventList: CalendarEventListJson = {
            route: 'calendar.index',
            message: 'Calendar events listing',
            data: CalendarEventResource.collection(events),
            maxEventsPerPage: maxEventsPerPage,
        };

        return context.response.json(eventList);
    }

    /**
     * The page of one event, at /calendar/:id: the shell the Vue
     * application starts in, which then reads the event from
     * /data/calendar/events/:id. An event that does not exist is answered
     * with the same shell and a 404, as the fallback route answers an
     * address with no route, so the Vue page says so under the true
     * status. A thrown not-found here would be answered with the
     * server's own error page, which has no Vue application in it.
     */
    public async showPage(context: Context): Promise<HttpResponse>
    {
        const event = await this.findEvent(context.request.params.id);

        return context.response.view(
            AppShellView,
            { hasSession: context.hasSession() },
            event === null ? HttpStatus.NOT_FOUND : HttpStatus.OK
        );
    }

    /** One event as JSON, for its page, or a 404 the page shows as "no such event". */
    public async event(context: Context): Promise<HttpResponse>
    {
        const id = context.request.params.id;
        const event = await this.findEvent(id);

        if (event === null)
        {
            this.notFound(`Calendar event '${id}' does not exist.`);
        }

        return context.response.json(CalendarEventResource.make(event));
    }

    /**
     * Queues a sync of the `provider` route parameter's calendar, to run a
     * minute from now. Under the sync driver, the default, the job runs at
     * once, inside this request, and the queue logs a warning that the delay
     * was not honoured; under the database driver a queue worker runs it
     * once the minute is up, and the response is a 202 whatever the job
     * does later. Under the sync driver the job's outcome reaches this
     * request: a sync that ran is recorded at `GET /activity` by the
     * Activity module's queued listener, a provider the app does not
     * support is dropped by the job kernel's handler (still a 202), and a
     * provider that cannot be reached fails the job on its one attempt,
     * which the controller's exception handler answers with a 503.
     */
    public async queueSync(context: Context): Promise<HttpResponse>
    {
        // The provider's name, validated like any input: a 422 for a name
        // too long to be one, so nothing unbounded reaches the queue.
        const provider = await context.request.paramAs('provider', v.string().required().max(64));

        await this.queue(SyncCalendarJob, { provider: provider }, { delay: Duration.ofMinutes(1) });

        return context.response.json({
            queued: 'SyncCalendarJob',
            provider: provider,
            connection: config.getOrFail<string>('queue.default'),
        }, HttpStatus.ACCEPTED);
    }

    public async show(context: Context): Promise<HttpResponse>
    {
        const id = context.request.params.id;

        // Demonstrates this.notFound() — when the handler matches, report() fires first
        // (logging the error) then render() produces a calendar-specific JSON 404 shape.
        // The framework default's render is skipped because render() returns a response.
        if (id === 'missing')
        {
            this.notFound(`Calendar event '${id}' does not exist.`);
        }

        return context.response.json({
            route: 'calendar.show',
            id,
        });
    }

    public async store(context: Context): Promise<HttpResponse>
    {
        // Validates the incoming body against CreateEventRequest. On failure,
        // ValidationException is thrown and the framework's exception chain
        // renders a 422 with the field-keyed errors map. On success, `data`
        // is fully typed from the schema declared inside
        // `CreateEventRequest.schema()` — no `as` casts at the call site.
        const data = await context.request.validate(CreateEventRequest);

        // Demo bootstrap only, the DatabaseDemo way: `create table if not
        // exists` keeps the route runnable on an empty database, until
        // migrations ship. It runs after validation, so a refused body
        // never reaches the database.
        await db().statement(calendarEventsCreateStatement());

        // The event's date is when it starts, read in the app's time zone:
        // calendar_events.date is a timestamp without one.
        const date = data.startsAt.atZone(config.getOrFail<IanaTimeZone>('app.timezone')).toLocalDateTime();
        const eventId = await this.createEventHandler.handle(new CreateEventAction(data.title, date));
        const createdEvent: CreatedCalendarEventJson = { route: 'calendar.store', id: eventId };

        return context.response.json(createdEvent, HttpStatus.CREATED);
    }

    public async destroy(context: Context): Promise<HttpResponse>
    {
        // TODO: wire this up to a DeleteEventHandler once it exists. The idiomatic
        // DELETE response is 204 No Content — `empty()` defaults to 204, or use
        // `noContent()` as a semantic alias for the same result.
        void context.request.params.id;
        return context.response.empty();
    }

    // Bracket-notation input-expansion diagnostics — echoes the parsed body and
    // query exactly as the framework expanded them, so the e2e build smoke
    // (scripts/e2e-build-smoke-test.ts) can prove the expansion wiring survives
    // the minified bundle end-to-end. `user[name]=Ada&tags[]=x&tags[]=y` becomes
    // { user: { name: 'Ada' }, tags: ['x', 'y'] }; a key nesting deeper than the
    // configured maxDepth is rejected with 400 malformed_input before this runs.
    // body.all() is async (the body may still be streaming); query.all() is sync.
    public async echoExpandedInput(context: Context): Promise<HttpResponse>
    {
        return context.response.json({
            body: await context.request.body.all(),
            query: context.request.query.all(),
        });
    }

    // Form-aware validate() diagnostics — runs CreateEventRequest over the
    // incoming body (JSON or form-encoded alike) and echoes the validated
    // payload plus the runtime type of `capacity`, so the e2e build smoke can
    // prove the schema-guided form coercion (`capacity=50` on the wire → the
    // number 50 in the payload) survives the minified bundle end-to-end. The
    // coercer dispatches on field-class identity (NumberField, BooleanField,
    // nested schemas, arrays), which is exactly the reflection-adjacent shape
    // the minify smoke exists to guard.
    public async echoValidatedEvent(context: Context): Promise<HttpResponse>
    {
        const data = await context.request.validate(CreateEventRequest);

        return context.response.json({
            data: data,
            capacityType: typeof data.capacity,
        });
    }

    /** The event with this id among those the read model holds, or `null`. */
    private async findEvent(id: string | undefined): Promise<CalendarEventDTO | null>
    {
        const events = await this.getEventsHandler.handle({});

        return events.find((event) => event.id === id) ?? null;
    }
}

export const CalendarController = bindController(CalendarControllerDefinition);
