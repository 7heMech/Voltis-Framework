import type { Context } from "#voltis/modules/Http/Context";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { RefusedFormSubmission } from "#voltis/modules/Http/ExceptionHandling/Types/RefusedFormSubmission";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";

/**
 * Answers a failed validation of a form a browser submitted by sending
 * the browser back to the page the form is on, with the validation
 * errors and the submitted input flashed to the session, so that page
 * can show the errors and fill the form in again.
 *
 * It answers a request only when all of these hold: its method is not
 * `GET` or `HEAD`, it asks for an HTML page (`request.wantsHtml()`), and
 * it has a session to flash to. Any other request is left for the caller
 * to answer with the `422`.
 *
 * A form refused for another reason that is shown as a field's message,
 * such as a CSRF token that is no longer the session's, is sent back the
 * same way, through `sendBackToForm()`.
 */
export class ValidationFailureRedirect
{
    public static readonly displayName: string = "ValidationFailureRedirect";

    /**
     * The most submitted input the redirect flashes, in bytes of the
     * input written as UTF-8 JSON: 64 KiB. A larger submission is sent
     * back with its errors alone, so one request cannot write an
     * unbounded body into the session.
     */
    public static readonly MAXIMUM_FLASHED_INPUT_BYTES: number = 64 * 1024;

    /**
     * Redirect the request back when it is one this answers, writing the
     * redirect on the context's response. `not-redirected` means nothing
     * was written or flashed, and the caller answers the request.
     */
    public static async attempt(
        error: ValidationException,
        context: Context
    ): Promise<{ readonly outcome: "redirected" } | { readonly outcome: "not-redirected" }>
    {
        return await ValidationFailureRedirect.sendBackToForm(context, {
            fieldErrors: error.errors,
            flashesSubmittedInput: true,
            refusalDescription: "A failed validation",
            answerWhenNotRedirected: "a 422",
        });
    }

    /**
     * Redirect a refused form submission back to its form, on the same
     * conditions as `attempt()`, with the submission's messages flashed,
     * and what was typed when the submission asks for that.
     * `not-redirected` means nothing was written or flashed, and the
     * caller answers the request.
     */
    public static async sendBackToForm(
        context: Context,
        submission: RefusedFormSubmission
    ): Promise<{ readonly outcome: "redirected" } | { readonly outcome: "not-redirected" }>
    {
        const request = context.request;
        const notRedirectedOpening = `${submission.refusalDescription} was answered with ${submission.answerWhenNotRedirected}, ` +
            "not a redirect back to its form, because the";

        if (request.isGet() || request.isHead() || request.wantsHtml() === false || context.hasSession() === false)
        {
            return { outcome: "not-redirected" };
        }

        if (context.canRedirect() === false)
        {
            log().channel("HTTP").debug(
                `${notRedirectedOpening} request's Context was built with no UrlGenerator to build the redirect with.`,
                { method: request.method, path: request.path }
            );

            return { outcome: "not-redirected" };
        }

        // Read before anything is flashed, so a request whose input cannot
        // be read leaves no errors in the session for a later page.
        const submitted = submission.flashesSubmittedInput
            ? await ValidationFailureRedirect.readSubmittedInput(context)
            : null;

        if (submitted !== null && submitted.outcome === "unreadable")
        {
            log().channel("HTTP").debug(
                `${notRedirectedOpening} request's body could not be read to flash its input.`,
                { method: request.method, path: request.path, reason: submitted.reason }
            );

            return { outcome: "not-redirected" };
        }

        const redirector = context.redirect.withErrors(submission.fieldErrors);

        if (submitted !== null)
        {
            ValidationFailureRedirect.flashInputWithinBudget(context, submitted.input, submission.refusalDescription);
        }

        // 303 has the browser fetch the form's page with a GET, whatever
        // method the form was submitted with.
        redirector.back({ status: HttpStatus.SEE_OTHER });

        // The same URL answers a JSON client with a 422, so a cache must
        // key the answer on the Accept header.
        context.response.vary("Accept");

        return { outcome: "redirected" };
    }

    private static async readSubmittedInput(context: Context): Promise<
        | { readonly outcome: "read"; readonly input: Readonly<Record<string, unknown>> }
        | { readonly outcome: "unreadable"; readonly reason: string }
    >
    {
        try
        {
            return { outcome: "read", input: await context.request.body.all() };
        }
        catch (readError)
        {
            return { outcome: "unreadable", reason: ThrownValueDescriber.messageOf(readError) };
        }
    }

    /**
     * Flash the submitted input when it fits the byte budget and the
     * session can hold it. When it does not, the redirect goes ahead with
     * the errors alone, and the reason is logged at debug level.
     */
    private static flashInputWithinBudget(
        context: Context,
        input: Readonly<Record<string, unknown>>,
        refusalDescription: string
    ): void
    {
        const request = context.request;
        const measured = ValidationFailureRedirect.measureInput(input);
        const withoutInputOpening = `${refusalDescription} was redirected back to its form with its errors but without its input,`;

        if (measured.outcome === "unmeasurable")
        {
            log().channel("HTTP").debug(
                `${withoutInputOpening} because the input could not be written as JSON to measure it.`,
                { method: request.method, path: request.path, reason: measured.reason }
            );

            return;
        }

        if (measured.bytes > ValidationFailureRedirect.MAXIMUM_FLASHED_INPUT_BYTES)
        {
            log().channel("HTTP").debug(
                `${withoutInputOpening} because the input is larger than the most the redirect flashes.`,
                {
                    method: request.method,
                    path: request.path,
                    inputBytes: measured.bytes,
                    maximumBytes: ValidationFailureRedirect.MAXIMUM_FLASHED_INPUT_BYTES,
                }
            );

            return;
        }

        try
        {
            context.redirect.withInput(input);
        }
        catch (refusal)
        {
            log().channel("HTTP").debug(
                `${withoutInputOpening} because the session refused to hold the input.`,
                { method: request.method, path: request.path, reason: ThrownValueDescriber.messageOf(refusal) }
            );
        }
    }

    /** The size of `input` written as UTF-8 JSON, the form the session stores it in. */
    private static measureInput(input: Readonly<Record<string, unknown>>):
        | { readonly outcome: "measured"; readonly bytes: number }
        | { readonly outcome: "unmeasurable"; readonly reason: string }
    {
        try
        {
            return { outcome: "measured", bytes: Buffer.byteLength(JSON.stringify(input), "utf8") };
        }
        catch (measureError)
        {
            return { outcome: "unmeasurable", reason: ThrownValueDescriber.messageOf(measureError) };
        }
    }
}
