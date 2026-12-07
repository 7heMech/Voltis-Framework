import { CrossOriginRequestError } from "./Errors/CrossOriginRequestError";
import { CsrfTokenUnavailableError } from "./Errors/CsrfTokenUnavailableError";
import { EmailUnverifiedError } from "./Errors/EmailUnverifiedError";
import { RedirectedRequestError } from "./Errors/RedirectedRequestError";
import { RequestFailedError } from "./Errors/RequestFailedError";
import { RequestTimedOutError } from "./Errors/RequestTimedOutError";
import { UnauthenticatedError } from "./Errors/UnauthenticatedError";
import { ValidationFailedError } from "./Errors/ValidationFailedError";
import { CallAbortSignal } from "./Internal/CallAbortSignal";
import type { AnswerBody } from "./Types/AnswerBody";
import type { ClientAnswer } from "./Types/ClientAnswer";
import type { ClientPage } from "./Types/ClientPage";
import type { ClientRequestOptions } from "./Types/ClientRequestOptions";
import type { ClientResponse } from "./Types/ClientResponse";
import type { ClientValidationFailure } from "./Types/ClientValidationFailure";
import type { FieldErrors } from "./Types/FieldErrors";
import type { VoltisClientOptions } from "./Types/VoltisClientOptions";

/**
 * How a page's scripts call the application they were loaded from:
 * JSON out, JSON back, with the session's cookie and its CSRF token
 * sent along.
 *
 *   ```ts
 *   const client = new VoltisClient();
 *
 *   const { data: events } = await client.get<EventJson[]>("/data/calendar/events");
 *
 *   const response = await client.post<EventJson, CreateEventInput>("/action/calendar/events", input);
 *
 *   if (response.ok)
 *   {
 *       show(response.data);
 *   }
 *   else
 *   {
 *       showMessages(response.error.fields.title);
 *   }
 *   ```
 *
 * What each request carries:
 *
 * - `Accept: application/json`, so the server answers with JSON and
 *   never with a page or a redirect back to a form.
 * - The session's cookie, since the request goes to the page's own
 *   origin.
 * - On every method but `GET`, the session's CSRF token, in the
 *   `X-CSRF-Token` header: the one the last answer carried, or, before
 *   any answer has carried one, the one in the page's `csrf-token` meta
 *   tag. A client given a `csrfTokenPath` that holds neither asks that
 *   route for the token first, and sends the request once it has one.
 *   A client with no such path sends none.
 *
 * The token needs no code. Every answer that carries one in its
 * `X-CSRF-Token` header gives the client the current token, which it
 * keeps and writes into the page's `csrf-token` meta tag, adding the tag
 * to a page that has none, so hand-written `fetch()` code that reads the
 * tag has it too. A token belongs to one session: once the application
 * has ended that session, as when the person signs out, it calls
 * `forgetCsrfToken()`, and the next request that needs a token asks
 * `csrfTokenPath` for the new one. A request the server refuses because
 * its token is missing or out of date (a `403` whose code is
 * `csrf_token_mismatch`) is sent once more, with the token that answer
 * carried. The server refuses such a request before any of the
 * application's code runs, so nothing is done twice. A request is never
 * sent a third time.
 *
 * What comes back:
 *
 * - A `2xx` answer gives `{ ok: true, status, data }`: its status, and
 *   its body, parsed, as the type the call names. The type is the
 *   caller's statement about the route and is not checked. An answer
 *   with no body has `undefined` as its data.
 * - From `post()`, `put()` and `patch()`, a `422` in the framework's
 *   validation shape gives `{ ok: false, status: 422, error }`, the
 *   error a `ValidationFailedError` with the server's message, without
 *   the `422 ` it starts with, and each field's messages: a form that
 *   needs correcting is an outcome to show, so it is handed back and
 *   not thrown. `ok` tells it from a `2xx` answer. The error's `fields`
 *   are typed by the input type the call names as its second type
 *   argument, nested paths included (`fields['attendees.0.email']`). A
 *   call that names none reads any path: the input type is never
 *   inferred from the object sent, since the server also reports the
 *   fields that object left out.
 * - `get()` and `delete()` send no input, so they hand back no
 *   failure: a `422` in the validation shape, as a query the server
 *   refused gets, throws that `ValidationFailedError`, with its
 *   fields' messages.
 * - A request that needed a token the client could not get from
 *   `csrfTokenPath` is not sent, and throws `CsrfTokenUnavailableError`.
 * - A `401`, from every method, runs the `onUnauthenticated` option
 *   and then throws `UnauthenticatedError`, so an application answers a
 *   lost sign-in in one place.
 * - A `403` whose code is `email_unverified`, from every method, runs
 *   the `onEmailUnverified` option and then throws
 *   `EmailUnverifiedError`: the route needs a verified email address
 *   and the signed-in user's is not, so an application sends them to
 *   the page where they verify it in one place.
 * - Any other answer outside `2xx` throws `RequestFailedError`, with
 *   the status and the body, from every method.
 *
 * A call waits for the server for thirty seconds, or for as long as
 * the client's `timeoutMs` option says, and then rejects with
 * `RequestTimedOutError`. The wait runs from the call until its answer
 * has been read, the request for a token and a second send after a
 * refusal for the token included. A call's own `timeoutMs` takes the
 * client's place, and `null` waits with no limit.
 *
 * A call can be given a `signal` as its last argument, to cancel it. An
 * aborted call rejects with the signal's reason, which is `fetch()`'s
 * own error, as a request the browser could not send does.
 *
 * It calls its own origin only. An address on another origin throws
 * `CrossOriginRequestError` before anything is sent, and a redirect is
 * not followed (`RedirectedRequestError`), so neither the cookie nor
 * the token can be sent to another site.
 *
 * It runs in a browser, and imports nothing that needs the server.
 */
export class VoltisClient
{
    public static readonly displayName: string = "VoltisClient";

    /** The name of the meta tag a view's `csrfMetaTag()` writes the session's token in. */
    private static readonly CSRF_META_NAME: string = "csrf-token";

    private static readonly CSRF_META_SELECTOR: string = `meta[name="${VoltisClient.CSRF_META_NAME}"]`;

    /** The header the token is sent in, and an answer carries the current one in. */
    private static readonly CSRF_HEADER_NAME: string = "X-CSRF-Token";

    /** The code of the `403` the server refuses a missing or out-of-date token with. */
    private static readonly CSRF_TOKEN_MISMATCH_CODE: string = "csrf_token_mismatch";

    private static readonly JSON_MEDIA_TYPE: string = "application/json";

    private static readonly FORBIDDEN_STATUS: 403 = 403;

    private static readonly UNPROCESSABLE_ENTITY_STATUS: 422 = 422;

    /** How long a call waits for the server when the client is given no `timeoutMs`: thirty seconds. */
    private static readonly DEFAULT_TIMEOUT_MS: number = 30_000;

    /**
     * The longest wait a browser's timer can hold, 2^31 - 1 milliseconds,
     * a little under 25 days. A browser runs a timer given more at once.
     */
    private static readonly LONGEST_TIMEOUT_MS: number = 2_147_483_647;

    private readonly sendRequest: (address: string, init: RequestInit) => Promise<Response>;
    private readonly page: ClientPage;
    private readonly onUnauthenticated: (() => void | Promise<void>) | null;
    private readonly onEmailUnverified: (() => void | Promise<void>) | null;

    /** The route asked for the session's CSRF token before a request that needs one, or `null` when none was named. */
    private readonly csrfTokenPath: string | null;

    /** How long a call waits for the server, in milliseconds, unless the call says otherwise, or `null` for no limit. */
    private readonly timeoutMs: number | null;

    /** The token the latest answer that carried one gave, or `null` while the client holds none. */
    private latestCsrfToken: string | null = null;

    /**
     * The answer of the request for a token that is on its way, or `null`
     * when none is. Requests that need a token at the same moment wait for
     * this one answer, so a page asks for one token, and the server makes
     * one session for it, however many requests it starts at once.
     */
    private pendingCsrfTokenAnswer: Promise<ClientAnswer> | null = null;

    public constructor(options: VoltisClientOptions = {})
    {
        this.onUnauthenticated = options.onUnauthenticated ?? null;
        this.onEmailUnverified = options.onEmailUnverified ?? null;
        this.csrfTokenPath = options.csrfTokenPath ?? null;
        this.timeoutMs = VoltisClient.readTimeoutMs(options.timeoutMs, VoltisClient.DEFAULT_TIMEOUT_MS);

        // The browser's own `window`, read through the few members the
        // client uses: the framework's type-check has no browser types.
        this.page = options.page ?? (globalThis as unknown as ClientPage);

        // Called through `globalThis` at each request, never taken off it
        // here: a browser's `fetch` refuses to run detached from its window.
        this.sendRequest = options.fetch ?? ((address, init) => globalThis.fetch(address, init));
    }

    /** Read from the application. Any answer outside `2xx` throws. */
    public async get<DataType = unknown>(path: string, options: ClientRequestOptions = {}): Promise<ClientResponse<DataType>>
    {
        return await this.requestWithoutInput<DataType>("GET", path, options);
    }

    /** Remove something, with no input. Any answer outside `2xx` throws. */
    public async delete<DataType = unknown>(path: string, options: ClientRequestOptions = {}): Promise<ClientResponse<DataType>>
    {
        return await this.requestWithoutInput<DataType>("DELETE", path, options);
    }

    public async post<DataType = unknown, InputType extends object = Record<string, unknown>>(
        path: string,
        input?: NoInfer<InputType>,
        options: ClientRequestOptions = {}
    ): Promise<ClientResponse<DataType> | ClientValidationFailure<InputType>>
    {
        return await this.requestWithInput<DataType, InputType>("POST", path, input, options);
    }

    public async put<DataType = unknown, InputType extends object = Record<string, unknown>>(
        path: string,
        input?: NoInfer<InputType>,
        options: ClientRequestOptions = {}
    ): Promise<ClientResponse<DataType> | ClientValidationFailure<InputType>>
    {
        return await this.requestWithInput<DataType, InputType>("PUT", path, input, options);
    }

    public async patch<DataType = unknown, InputType extends object = Record<string, unknown>>(
        path: string,
        input?: NoInfer<InputType>,
        options: ClientRequestOptions = {}
    ): Promise<ClientResponse<DataType> | ClientValidationFailure<InputType>>
    {
        return await this.requestWithInput<DataType, InputType>("PATCH", path, input, options);
    }

    /**
     * Forgets the CSRF token the client holds, and empties the page's
     * `csrf-token` meta tag, for when the application has ended the
     * session the token belonged to: right after the person signs out,
     * or when the server says nobody is signed in. A request that needs
     * a token then asks `csrfTokenPath` for the new one first. Without
     * this, the next such request sends the old token, is refused, and
     * is sent once more with the new one the refusal carried.
     */
    public forgetCsrfToken(): void
    {
        this.latestCsrfToken = null;
        this.page.document.querySelector(VoltisClient.CSRF_META_SELECTOR)?.setAttribute("content", "");
    }

    private async requestWithoutInput<DataType>(
        method: string,
        path: string,
        options: ClientRequestOptions
    ): Promise<ClientResponse<DataType>>
    {
        const answer = await this.sendAndReadAnswer(method, path, undefined, options);

        if (answer.ok === false)
        {
            throw VoltisClient.failureOf(method, path, answer.status, answer.body);
        }

        return { ok: true, status: answer.status, data: VoltisClient.requireJson(method, path, answer.status, answer.body) as DataType };
    }

    private async requestWithInput<DataType, InputType extends object>(
        method: string,
        path: string,
        input: InputType | undefined,
        options: ClientRequestOptions
    ): Promise<ClientResponse<DataType> | ClientValidationFailure<InputType>>
    {
        const answer = await this.sendAndReadAnswer(method, path, input, options);

        if (answer.ok)
        {
            return { ok: true, status: answer.status, data: VoltisClient.requireJson(method, path, answer.status, answer.body) as DataType };
        }

        const failure = VoltisClient.failureOf<InputType>(method, path, answer.status, answer.body);

        if (failure instanceof ValidationFailedError)
        {
            return { ok: false, status: VoltisClient.UNPROCESSABLE_ENTITY_STATUS, error: failure };
        }

        throw failure;
    }

    /**
     * Sends the request and reads the server's answer. A request that
     * sends the CSRF token first gets one from `csrfTokenPath`, when the
     * client holds none. A request the server refused for its CSRF token
     * is sent once more, with the token that refusal carried, and the
     * second answer is the one handed back, whatever it is. A refusal
     * that carried no token is handed back as it is. Two answers are
     * never handed back, and throw: a `401`, and a `403` that says the
     * signed-in user's email address is not verified.
     *
     * The call's time limit covers every request it sends, and ends once
     * the answer has been read: the application's `onUnauthenticated` and
     * `onEmailUnverified` run outside it.
     */
    private async sendAndReadAnswer(method: string, path: string, input: object | undefined, options: ClientRequestOptions): Promise<ClientAnswer>
    {
        // Resolved before anything is sent, so the token only ever goes to
        // the page's own origin.
        const address = this.resolveOwnOriginAddress(path);
        const timeoutMs = VoltisClient.readTimeoutMs(options.timeoutMs, this.timeoutMs);

        const makeTimeoutError = (passedTimeoutMs: number): Error =>
        {
            return new RequestTimedOutError(method, path, passedTimeoutMs);
        };

        const callSignal = CallAbortSignal.start(options.signal, timeoutMs, makeTimeoutError);

        let answer: ClientAnswer;

        try
        {
            if (method !== "GET")
            {
                await this.askForCsrfTokenWhenNoneIsHeld(method, path, callSignal.signal);
            }

            const firstAnswer = await this.sendOnce(method, path, address, input, callSignal.signal);

            answer = VoltisClient.canBeSentAgainWithNewToken(method, firstAnswer)
                ? await this.sendOnce(method, path, address, input, callSignal.signal)
                : firstAnswer;
        }
        catch (sendError)
        {
            throw callSignal.timeoutError ?? sendError;
        }
        finally
        {
            callSignal.release();
        }

        if (answer.status === UnauthenticatedError.STATUS)
        {
            if (this.onUnauthenticated !== null)
            {
                await this.onUnauthenticated();
            }

            throw new UnauthenticatedError(
                `The server answered ${method} ${path} with ${answer.status}: nobody is signed in.`,
                answer.body.value
            );
        }

        if (VoltisClient.saysEmailIsUnverified(answer))
        {
            if (this.onEmailUnverified !== null)
            {
                await this.onEmailUnverified();
            }

            throw new EmailUnverifiedError(
                `The server answered ${method} ${path} with ${answer.status}: the signed-in user's email address is not verified.`,
                answer.body.value
            );
        }

        return answer;
    }

    /**
     * Gets the session's CSRF token from `csrfTokenPath` before a
     * request that sends it, when the client holds none and the page's
     * meta tag has none. A client with no `csrfTokenPath`, or one that
     * holds a token, sends nothing here. An answer outside `2xx` throws
     * `CsrfTokenUnavailableError`, so the request is not sent. A `2xx`
     * answer that carried no token, as a route that keeps no session
     * gives, leaves the request to be sent without one, for the server
     * to judge.
     *
     * A call's signal, aborted by its caller or by its time limit, ends
     * that call's own wait, and leaves the request for the token to the
     * calls still waiting for it. That request has a time limit of its
     * own, the client's `timeoutMs`, so one the server never answers ends,
     * and the next call that needs a token asks again.
     */
    private async askForCsrfTokenWhenNoneIsHeld(method: string, path: string, callSignal: AbortSignal | undefined): Promise<void>
    {
        const csrfTokenPath = this.csrfTokenPath;

        if (csrfTokenPath === null || this.heldCsrfToken() !== null)
        {
            return;
        }

        callSignal?.throwIfAborted();

        const tokenAnswer = await VoltisClient.waitUnlessAborted(this.csrfTokenAnswerFrom(csrfTokenPath), callSignal);

        if (tokenAnswer.ok === false)
        {
            throw new CsrfTokenUnavailableError(
                `The server answered GET ${csrfTokenPath} with ${tokenAnswer.status} when asked for a CSRF token, so ${method} ${path} was not sent.`,
                tokenAnswer.status,
                tokenAnswer.body.value
            );
        }
    }

    /**
     * The answer to the request for a token: the one on its way, or a new
     * one. A new request is sent at the call; the promise is its answer.
     * `sendOnce()` keeps the token the answer's header carries. Once the
     * request has settled, either way, it is no longer the one on its
     * way, so the next request that finds no token held asks again.
     */
    private csrfTokenAnswerFrom(csrfTokenPath: string): Promise<ClientAnswer>
    {
        if (this.pendingCsrfTokenAnswer !== null)
        {
            return this.pendingCsrfTokenAnswer;
        }

        const tokenAnswer = this.sendCsrfTokenRequest(csrfTokenPath);

        const forgetSettledRequest = (): void =>
        {
            if (this.pendingCsrfTokenAnswer === tokenAnswer)
            {
                this.pendingCsrfTokenAnswer = null;
            }
        };

        this.pendingCsrfTokenAnswer = tokenAnswer;
        tokenAnswer.then(forgetSettledRequest, forgetSettledRequest);

        return tokenAnswer;
    }

    /**
     * Sends the `GET` for a token, with the client's own time limit. A
     * path that leaves the page's origin rejects, as any request's does.
     */
    private async sendCsrfTokenRequest(csrfTokenPath: string): Promise<ClientAnswer>
    {
        const address = this.resolveOwnOriginAddress(csrfTokenPath);

        const makeTimeoutError = (passedTimeoutMs: number): Error =>
        {
            return new RequestTimedOutError("GET", csrfTokenPath, passedTimeoutMs);
        };

        const requestSignal = CallAbortSignal.start(undefined, this.timeoutMs, makeTimeoutError);

        try
        {
            return await this.sendOnce("GET", csrfTokenPath, address, undefined, requestSignal.signal);
        }
        catch (requestError)
        {
            throw requestSignal.timeoutError ?? requestError;
        }
        finally
        {
            requestSignal.release();
        }
    }

    /**
     * Waits for `work`, or rejects with the signal's reason as soon as
     * `signal` is aborted, whichever comes first. `work` itself goes on,
     * for anyone else who waits for it.
     */
    private static async waitUnlessAborted<ValueType>(work: Promise<ValueType>, signal: AbortSignal | undefined): Promise<ValueType>
    {
        if (signal === undefined)
        {
            return await work;
        }

        return await new Promise<ValueType>((resolveWait, rejectWait) =>
        {
            const rejectWithAbortReason = (): void =>
            {
                rejectWait(signal.reason);
            };

            const settleWithValue = (value: ValueType): void =>
            {
                signal.removeEventListener("abort", rejectWithAbortReason);
                resolveWait(value);
            };

            const settleWithFailure = (failure: unknown): void =>
            {
                signal.removeEventListener("abort", rejectWithAbortReason);
                rejectWait(failure);
            };

            signal.addEventListener("abort", rejectWithAbortReason, { once: true });
            work.then(settleWithValue, settleWithFailure);
        });
    }

    /**
     * A time limit as it was given: `whenLeftOut` when it was left out,
     * `null` for no limit, or a whole number of milliseconds from 1 to the
     * longest wait a browser's timer can hold. Any other value throws a
     * `RangeError`, since a browser runs a timer given more at once, and a
     * limit of no time, or of part of a millisecond, is a mistake.
     */
    private static readTimeoutMs(timeoutMs: number | null | undefined, whenLeftOut: number | null): number | null
    {
        if (timeoutMs === undefined)
        {
            return whenLeftOut;
        }

        if (timeoutMs === null)
        {
            return null;
        }

        if (Number.isSafeInteger(timeoutMs) === false || timeoutMs < 1 || timeoutMs > VoltisClient.LONGEST_TIMEOUT_MS)
        {
            throw new RangeError(
                `A VoltisClient timeoutMs must be a whole number of milliseconds from 1 to ${VoltisClient.LONGEST_TIMEOUT_MS}, `
                + `or null to wait with no limit, and was given ${String(timeoutMs)}.`
            );
        }

        return timeoutMs;
    }

    /**
     * Whether `answer` is the server refusing the request because the
     * signed-in user's email address is not verified: a `403` whose
     * code is `email_unverified`. A `403` with any other code, or with
     * a body that is not JSON, is some other refusal.
     */
    private static saysEmailIsUnverified(answer: ClientAnswer): boolean
    {
        return answer.status === EmailUnverifiedError.STATUS
            && answer.body.isJson
            && VoltisClient.isRecord(answer.body.value)
            && answer.body.value["code"] === EmailUnverifiedError.ANSWER_CODE;
    }

    /**
     * Whether `answer` is the server refusing the request for its CSRF
     * token while handing over the current one: a `403` whose code is
     * `csrf_token_mismatch`, with the token in its header. Only a method
     * that sends the token can be refused for it.
     */
    private static canBeSentAgainWithNewToken(method: string, answer: ClientAnswer): boolean
    {
        return method !== "GET"
            && answer.carriedCsrfToken
            && answer.status === VoltisClient.FORBIDDEN_STATUS
            && answer.body.isJson
            && VoltisClient.isRecord(answer.body.value)
            && answer.body.value["code"] === VoltisClient.CSRF_TOKEN_MISMATCH_CODE;
    }

    private async sendOnce(
        method: string,
        path: string,
        address: string,
        input: object | undefined,
        signal: AbortSignal | undefined
    ): Promise<ClientAnswer>
    {
        const headers: Record<string, string> = { "Accept": VoltisClient.JSON_MEDIA_TYPE };

        const csrfToken = method === "GET" ? null : this.heldCsrfToken();

        if (csrfToken !== null)
        {
            headers[VoltisClient.CSRF_HEADER_NAME] = csrfToken;
        }

        const init: RequestInit = {
            method: method,
            headers: headers,
            credentials: "same-origin",
            redirect: "manual",
        };

        if (input !== undefined)
        {
            headers["Content-Type"] = VoltisClient.JSON_MEDIA_TYPE;
            init.body = JSON.stringify(input);
        }

        if (signal !== undefined)
        {
            init.signal = signal;
        }

        const response = await this.sendRequest(address, init);
        const carriedCsrfToken = this.keepCsrfTokenOf(response);

        // A browser hides a redirect it was told not to follow behind an
        // answer of this type, with no status. Elsewhere the redirect's
        // own status is what comes back.
        if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400))
        {
            throw new RedirectedRequestError(method, path);
        }

        return {
            status: response.status,
            ok: response.ok,
            body: await VoltisClient.readBody(response),
            carriedCsrfToken: carriedCsrfToken,
        };
    }

    /**
     * Keeps the CSRF token an answer carried in its header, as the one to
     * send from now on, and writes it into the page's meta tag. Answers
     * whether the answer carried one.
     */
    private keepCsrfTokenOf(response: Response): boolean
    {
        const csrfToken = response.headers.get(VoltisClient.CSRF_HEADER_NAME);

        if (csrfToken === null || csrfToken === "")
        {
            return false;
        }

        this.latestCsrfToken = csrfToken;
        this.writeCsrfTokenToPage(csrfToken);

        return true;
    }

    /** The token to send: the one the client holds, else the page's meta tag's, else none. */
    private heldCsrfToken(): string | null
    {
        return this.latestCsrfToken ?? this.readCsrfTokenFromPage();
    }

    /**
     * Writes `csrfToken` into the page's `csrf-token` meta tag, so code
     * that reads the tag itself holds the current token. A page with no
     * such tag is given one, in its `<head>`.
     */
    private writeCsrfTokenToPage(csrfToken: string): void
    {
        const pageDocument = this.page.document;
        const existingTag = pageDocument.querySelector(VoltisClient.CSRF_META_SELECTOR);

        if (existingTag !== null)
        {
            existingTag.setAttribute("content", csrfToken);

            return;
        }

        if (pageDocument.head === null)
        {
            return;
        }

        const newTag = pageDocument.createElement("meta");

        newTag.setAttribute("name", VoltisClient.CSRF_META_NAME);
        newTag.setAttribute("content", csrfToken);
        pageDocument.head.appendChild(newTag);
    }

    /**
     * The address to send to: `path` read against the page's own
     * origin, the way the browser itself would read it. Anything that
     * leaves that origin is refused, whichever way it is written: a
     * full URL, one that starts `//`, or one a browser reads as such.
     * So is an address on another scheme that reports the same origin,
     * such as a `blob:` URL the page made, which is not the application.
     * A page whose origin is `null` (a sandboxed frame, a file opened
     * from disk) cannot be read against at all, so every address is
     * refused there.
     */
    private resolveOwnOriginAddress(path: string): string
    {
        const ownOrigin = this.page.location.origin;
        let ownOriginAddress: URL;
        let address: URL;

        try
        {
            ownOriginAddress = new URL(ownOrigin);
            address = new URL(path, ownOrigin);
        }
        catch (parseError)
        {
            throw new CrossOriginRequestError({ cause: parseError });
        }

        if (address.origin !== ownOrigin || address.protocol !== ownOriginAddress.protocol)
        {
            throw new CrossOriginRequestError();
        }

        return address.href;
    }

    private readCsrfTokenFromPage(): string | null
    {
        const metaTag = this.page.document.querySelector(VoltisClient.CSRF_META_SELECTOR);
        const token = metaTag === null ? null : metaTag.getAttribute("content");

        return token === null || token === "" ? null : token;
    }

    /**
     * An answer's body: parsed when it is JSON, its text when it is
     * not, and `null` when it has none.
     */
    private static async readBody(response: Response): Promise<AnswerBody>
    {
        const text = await response.text();

        if (text === "")
        {
            return { isJson: false, value: null };
        }

        try
        {
            return { isJson: true, value: JSON.parse(text) as unknown };
        }
        catch
        {
            // Not JSON: the text itself is what the caller is given.
            return { isJson: false, value: text };
        }
    }

    /**
     * The value a `2xx` answer hands back: its parsed body, or
     * `undefined` when it has none. A body that is not JSON is a
     * failure, since the caller asked for a value and was sent a page
     * or plain text.
     */
    private static requireJson(method: string, path: string, status: number, body: AnswerBody): unknown
    {
        if (body.isJson)
        {
            return body.value;
        }

        if (body.value === null)
        {
            return undefined;
        }

        throw new RequestFailedError(
            `The server answered ${method} ${path} with ${status} and a body that is not JSON.`,
            status,
            body.value
        );
    }

    /**
     * An answer outside `2xx`, as the error it is: the validation
     * failure a `422` in the framework's shape describes, with its
     * fields' messages, or the request's failure, with the status and
     * the body as sent.
     */
    private static failureOf<InputType>(
        method: string,
        path: string,
        status: number,
        body: AnswerBody
    ): ValidationFailedError<InputType> | RequestFailedError
    {
        const validationFailure = status === VoltisClient.UNPROCESSABLE_ENTITY_STATUS && body.isJson
            ? VoltisClient.readValidationFailure<InputType>(body.value)
            : null;

        return validationFailure ?? new RequestFailedError(`The server answered ${method} ${path} with ${status}.`, status, body.value);
    }

    /**
     * The validation failure a `422` body describes, or `null` when the
     * body is not in the framework's shape: an object whose `errors` is
     * an object of lists of text, by field.
     *
     * The messages are copied into an object with no prototype, field
     * by field, so a field name the server sent can never be read as,
     * or stand in for, a property every object has.
     */
    private static readValidationFailure<InputType>(body: unknown): ValidationFailedError<InputType> | null
    {
        if (VoltisClient.isRecord(body) === false || VoltisClient.isRecord(body["errors"]) === false)
        {
            return null;
        }

        const fields: Record<string, readonly string[]> = Object.create(null) as Record<string, readonly string[]>;

        for (const [fieldPath, messages] of Object.entries(body["errors"]))
        {
            if (Array.isArray(messages) === false || messages.every((message) => typeof message === "string") === false)
            {
                return null;
            }

            fields[fieldPath] = Object.freeze([...(messages as string[])]);
        }

        const message = typeof body["message"] === "string"
            ? VoltisClient.withoutStatusPrefix(body["message"])
            : "The input was not valid.";

        return new ValidationFailedError<InputType>(message, Object.freeze(fields) as FieldErrors<InputType>);
    }

    /**
     * The validation message as a page shows it. The framework's JSON
     * envelope starts every message with its status, for logs and
     * developer tools (`422 The title is required.`), so that `422 ` is
     * left out. A message that does not start with it is kept as the
     * server sent it.
     */
    private static withoutStatusPrefix(sentMessage: string): string
    {
        const statusPrefix = `${VoltisClient.UNPROCESSABLE_ENTITY_STATUS} `;

        return sentMessage.startsWith(statusPrefix) ? sentMessage.slice(statusPrefix.length) : sentMessage;
    }

    private static isRecord(candidate: unknown): candidate is Record<string, unknown>
    {
        return typeof candidate === "object" && candidate !== null && Array.isArray(candidate) === false;
    }
}
