// Composed over `minimal-app` as `modules/Expand/Interface/Controllers/ExpandController.ts`.
import { Context, Controller, HttpResponse, bindController } from "#voltis/modules/Http/main";

/**
 * Drives the bracket-key input-expansion feature suite. Each action echoes the
 * parsed, bracket-expanded input straight back as JSON, so whatever the
 * assembled expansion engine produced (nested objects from `user[name]`, arrays
 * from `tags[]`) is directly visible in the response and assertable over the
 * wire.
 *
 * - POST /expand echoes `request.body.all()` — the form-body parse path.
 * - GET  /expand echoes `request.query.all()` — the query-string parse path.
 *
 * Both reach the same {@link BracketKeyExpander} the framework wires from
 * `config/http.ts`, so a request that breaches the fixture's small
 * `bracketExpansion` limits is rejected with a 400 before either echo runs.
 */
export class ExpandControllerDefinition extends Controller
{
    public async echoBody(context: Context): Promise<HttpResponse>
    {
        const body = await context.request.body.all();

        return context.response.json(body);
    }

    public echoQuery(context: Context): HttpResponse
    {
        return context.response.json(context.request.query.all());
    }
}

export const ExpandController = bindController(ExpandControllerDefinition);
