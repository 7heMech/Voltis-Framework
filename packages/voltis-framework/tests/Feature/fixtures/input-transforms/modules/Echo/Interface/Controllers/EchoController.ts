import { Context, Controller, HttpResponse, bindController } from "@voltis/modules/Http/main";

/**
 * Drives the input-transform feature suite. Every action echoes the parsed
 * request body straight back as JSON via `request.body.all()`, so whatever the
 * input-transform pipeline did to the parsed view (trim, empty→null, recursing
 * into nested structures) is directly visible in the response and assertable
 * over the wire.
 *
 * The two actions are identical in code; they exist as separate methods only so
 * the route file can wire one with the full global transform stack and the other
 * with a `.withoutInputTransform(ConvertEmptyStringsToNull)` opt-out — proving
 * the per-route exclusion reaches the parsed body on a real request.
 */
export class EchoControllerDefinition extends Controller
{
    // Default route: the full global transform stack (TrimStrings then
    // ConvertEmptyStringsToNull) applies to the echoed body.
    public echo(context: Context): Promise<HttpResponse>
    {
        return this.respondWithBody(context);
    }

    // Opt-out route: the route declares
    // `.withoutInputTransform(ConvertEmptyStringsToNull)`, so only TrimStrings
    // applies — an empty field survives as "" rather than being nulled.
    public echoWithoutEmptyToNull(context: Context): Promise<HttpResponse>
    {
        return this.respondWithBody(context);
    }

    private async respondWithBody(context: Context): Promise<HttpResponse>
    {
        const body = await context.request.body.all();

        return context.response.json(body);
    }
}

export const EchoController = bindController(EchoControllerDefinition);
