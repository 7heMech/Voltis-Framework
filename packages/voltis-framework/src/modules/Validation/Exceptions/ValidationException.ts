/**
 * Channel-agnostic exception thrown when a `SchemaValidator` or
 * `RequestValidation` finds the input invalid.
 *
 * The exception carries the structured per-field error map produced
 * by `ErrorBag.all()` and a machine-readable `code` tag — both
 * meaningful in every channel the framework supports. It deliberately
 * does NOT carry any HTTP knowledge (no status code, no import from
 * `voltis/http`): the translation to a 422 response shape lives in
 * the HTTP layer's `DefaultExceptionHandler`, and other channels
 * (CLI commands, queued jobs, background services) translate the
 * same exception however their transport requires.
 *
 * Userland that wants to render validation failures differently per
 * route or per controller can register an `HttpExceptionHandler` for
 * `ValidationException` (mapped via the userland `HttpKernel`'s
 * `exceptionHandlers` field) and override `render()` / `report()` —
 * the framework's default handler runs as a safety floor when no
 * userland handler claims the exception. Future channel handlers
 * (jobs, console commands) follow the same shape against their own
 * `Context` types.
 *
 * Note the deliberate API split with `voltis/http`: the validator
 * throws this class, NOT `HttpException`. Consumers of the
 * validation module that live outside HTTP (e.g. a `ConsoleCommand`
 * that calls `v.validate(data, schema)` on its arguments) can catch
 * this exception cleanly and surface the errors as exit-code + stderr
 * output without ever touching the HTTP module.
 */
export class ValidationException extends Error
{
    /**
     * Minification-safe display name. Read by
     * `readConstructorName(...)` so diagnostic messages (duplicate-
     * mapping rejections, exception-handler dispatch traces, log
     * entries) stay readable in minified production bundles where
     * `class.name` collapses to a single letter.
     */
    public static readonly displayName: string = "ValidationException";

    public readonly code: string;
    public readonly errors: Readonly<Record<string, string[]>>;

    public constructor(
        errors: Record<string, string[]>,
        message?: string,
        options?: { cause?: unknown }
    )
    {
        super(message ?? "The given data was invalid.", options);
        this.name = "ValidationException";
        this.code = "validation_failed";
        this.errors = errors;
    }
}
