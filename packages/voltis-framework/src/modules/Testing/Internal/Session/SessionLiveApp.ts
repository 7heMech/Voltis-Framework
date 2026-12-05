import { fileURLToPath } from "node:url";

import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { Application } from "@voltis/modules/System/Application";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/** A response the session live app gave, read whole. */
export type SessionLiveAnswer = {
    readonly status: number;
    readonly headers: Headers;
    readonly setCookies: readonly string[];
    readonly body: string;
};

/**
 * An answer as two answers to two requests are compared whole: its
 * status, and its JSON body without the request's id, which differs for
 * every request, or `null` for an answer with no body.
 */
export type AnswerWithoutRequestId = {
    readonly status: number;
    readonly body: unknown;
};

/** What a request to the session live app carries beyond its method and path. */
export type SessionLiveRequest = {
    /** The `Cookie` header, or none. */
    readonly cookie?: string | null;
    readonly headers?: Record<string, string>;

    /** The request's body, sent as it is. */
    readonly body?: string;
};

/**
 * A real app with sessions on, composed over the Database module's
 * `live-app` fixture and served on a socket: the overrides in
 * `Session/tests/fixtures/session-live-app/overrides/` turn sessions on,
 * allow a credentialed front end through CORS, and add a module of
 * session routes. `serve()` also installs the session table, through the
 * app's own `SessionManager`, so the app can store a session at once.
 * A case adds files of its own, a module of views say, through
 * `extraOverrides`, which go over the fixture's.
 */
export class SessionLiveApp
{
    public static readonly displayName: string = "SessionLiveApp";

    /** The front end the app's CORS policy lets through with credentials. */
    public static readonly FRONT_END_ORIGIN: string = "http://front.example.test";

    private static readonly OVERRIDES_ROOT: string = fileURLToPath(new URL("../../../Session/tests/fixtures/session-live-app/overrides", import.meta.url));

    private static readonly OVERRIDE_PATHS: readonly string[] = [
        "config/session.ts",
        "config/cors.ts",
        "modules/SessionProbe/SessionProbeModule.ts",
        "modules/SessionProbe/Interface/Routes/session-probe.routes.ts",
    ];

    /**
     * Composes the app over the harness's coordinates and returns its
     * root, without booting it: for a case that builds the app or spawns
     * it as a process of its own.
     */
    public static async compose(
        harness: LiveDatabaseHarness,
        applicationName: string,
        extraOverrides: FixtureOverrides = {}
    ): Promise<string>
    {
        return await LiveApp.compose(
            {
                default: "primary",
                bootCheck: "off",
                connections: { primary: harness.connectionConfigEntry({ applicationName: applicationName }) },
            },
            {
                ...Object.fromEntries(SessionLiveApp.OVERRIDE_PATHS.map((relativePath) => [
                    relativePath,
                    { copyFrom: `${SessionLiveApp.OVERRIDES_ROOT}/${relativePath}` },
                ])),
                ...extraOverrides,
            }
        );
    }

    /** Composes the app over the harness's coordinates, boots and serves it, and installs the session table. */
    public static async serve(
        harness: LiveDatabaseHarness,
        applicationName: string,
        extraOverrides: FixtureOverrides = {}
    ): Promise<Application>
    {
        const composedRoot = await SessionLiveApp.compose(harness, applicationName, extraOverrides);
        const application = await LiveApp.serve(composedRoot);

        await (await (await application.container.resolve(SessionManager)).tableInstaller()).install();

        return application;
    }

    /** Sends one request to the app, not following a redirect, and reads the response whole. */
    public static async send(application: Application, method: string, path: string, request: SessionLiveRequest = {}): Promise<SessionLiveAnswer>
    {
        return await SessionLiveApp.sendTo(application.serverUrl, method, path, request);
    }

    /**
     * Sends one request to the app serving at `baseUrl`, such as a built
     * app run as a process of its own, as `send()` does.
     */
    public static async sendTo(baseUrl: string, method: string, path: string, request: SessionLiveRequest = {}): Promise<SessionLiveAnswer>
    {
        const response = await fetch(new URL(path, baseUrl), {
            method: method,
            redirect: "manual",
            ...(request.body === undefined ? {} : { body: request.body }),
            headers: {
                "Accept": "application/json",
                ...(request.cookie === undefined || request.cookie === null ? {} : { "Cookie": request.cookie }),
                ...(request.headers ?? {}),
            },
        });

        return { status: response.status, headers: response.headers, setCookies: response.headers.getSetCookie(), body: await response.text() };
    }

    /** The `name=value` pair of the session cookie an answer set, for a later request's `Cookie` header, or `null` when it set none. */
    public static sessionCookieOf(answer: SessionLiveAnswer): string | null
    {
        const sessionSetCookie = answer.setCookies.find((setCookie) => setCookie.startsWith("user_session="));

        return sessionSetCookie === undefined ? null : sessionSetCookie.split(";")[0] as string;
    }

    /** The `code` a JSON error answer carries, or `null` for a body that names none. */
    public static errorCodeOf(answer: SessionLiveAnswer): unknown
    {
        const body: unknown = JSON.parse(answer.body);

        if (typeof body !== "object" || body === null)
        {
            return null;
        }

        return Reflect.get(body, "code") ?? null;
    }

    /**
     * `answer` as its status and its JSON body without the request's id
     * the error handler adds to it, so two answers to two requests can be
     * compared whole: a refusal that differed in anything but its id
     * would tell a visitor which of two cases it met.
     */
    public static withoutRequestId(answer: SessionLiveAnswer): AnswerWithoutRequestId
    {
        if (answer.body === "")
        {
            return { status: answer.status, body: null };
        }

        const body: unknown = JSON.parse(answer.body);

        if (typeof body !== "object" || body === null || Array.isArray(body))
        {
            return { status: answer.status, body: body };
        }

        return { status: answer.status, body: Object.fromEntries(Object.entries(body).filter(([fieldName]) => fieldName !== "requestId")) };
    }
}
