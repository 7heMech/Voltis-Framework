import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { config } from 'voltis/config';

import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';
import { CalendarControllerExceptionHandler } from '@modules/Calendar/Interface/Controllers/Exceptions/CalendarControllerExceptionHandler';
import { CreateEventRequest } from '@modules/Calendar/Interface/Requests/CreateEventRequest';
import { CalendarEventResource } from '@modules/Calendar/Interface/Resources/CalendarEventResource';

export class CalendarControllerDefinition extends Controller
{
    protected static override exceptionHandler = CalendarControllerExceptionHandler;

    private readonly getEventsHandler: GetEventsHandler

    public constructor(getEventsHandler: GetEventsHandler)
    {
        super();
        this.getEventsHandler = getEventsHandler;
    }

    public async index(context: Context): Promise<HttpResponse>
    {
        const events = await this.getEventsHandler.handle({});

        // `maxEventsPerPage` is exposed in the response so the e2e build
        // smoke test can prove the validated config tree survives
        // minification — the value is contributed by `CalendarModule.config()`
        // and read here via the global `config()` helper.
        const maxEventsPerPage = config<number>('calendar.maxEventsPerPage', 100);

        return context.response.json({
            route: 'calendar.index',
            message: 'Calendar events listing',
            data: CalendarEventResource.collection(events),
            maxEventsPerPage: maxEventsPerPage,
        });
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

        return context.response.json({
            route: 'calendar.store',
            message: 'Create calendar event — TODO: implement via CreateEventHandler',
            data: data,
        });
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
}

export const CalendarController = bindController(CalendarControllerDefinition);
