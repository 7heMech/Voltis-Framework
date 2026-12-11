import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { JsonFormatter } from "#voltis/modules/Logging/Formatters/JsonFormatter";
import { PrettyFormatter } from "#voltis/modules/Logging/Formatters/PrettyFormatter";
import { Logger } from "#voltis/modules/Logging/Logger";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { LogRecordWriter } from "#voltis/modules/Logging/LogRecordWriter";
import { FileTransport } from "#voltis/modules/Logging/Transports/FileTransport";
import { RedactionSentinels } from "#voltis/modules/Testing/Internal/Assertions/RedactionSentinels";
import { createTempLogDirectory, removeTempLogDirectory } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The secrets sweep for the logs. A library's error can carry a request's
 * credentials in many places at once (a header, an address, the raw
 * request it kept, a response body), and an application logs such an
 * error whole whenever it goes unhandled. This file plants a distinct
 * value in each of those places, logs the error through a real logger
 * into a JSON file and a pretty file, and proves that none of the planted
 * values is in either file, with the rules a new app starts with. A
 * second run with masking turned off finds every planted value, which
 * proves each one sits where the log really writes it.
 */

/** Where each secret is planted, named for the failure message. */
type PlantedSecrets = Readonly<Record<
    | "logMessageAddress"
    | "logMessagePair"
    | "contextField"
    | "contextNestedPassword"
    | "errorMessageAddress"
    | "requestAddressQuery"
    | "authorizationHeader"
    | "apiKeyHeader"
    | "basicAuthPassword"
    | "requestBodyText"
    | "rawRequestAuthorizationLine"
    | "rawRequestCookieLine"
    | "rawRequestPathQuery"
    | "responseSetCookieHeader"
    | "responseFlatHeaderList"
    | "responseBodyToken"
    | "responseBodyEchoedPassword"
    | "causeConnectionString"
    | "fetchAddressPassword"
    | "fetchAddressQuery"
    | "fetchHeadersEntry"
    | "fetchCookieMapEntry"
    | "fetchCauseBearer",
    string
>>;

/**
 * Plants one value for each place. Each is labelled with letters and hyphens only, since it is
 * written into addresses, header lines and JSON text, and must read there as a real credential does.
 */
function plantSecrets(sentinels: RedactionSentinels): PlantedSecrets
{
    return {
        logMessageAddress: sentinels.plant("log-message-address"),
        logMessagePair: sentinels.plant("log-message-pair"),
        contextField: sentinels.plant("context-field"),
        contextNestedPassword: sentinels.plant("context-nested-password"),
        errorMessageAddress: sentinels.plant("error-message-address"),
        requestAddressQuery: sentinels.plant("request-address-query"),
        authorizationHeader: sentinels.plant("authorization-header"),
        apiKeyHeader: sentinels.plant("api-key-header"),
        basicAuthPassword: sentinels.plant("basic-auth-password"),
        requestBodyText: sentinels.plant("request-body-text"),
        rawRequestAuthorizationLine: sentinels.plant("raw-request-authorization-line"),
        rawRequestCookieLine: sentinels.plant("raw-request-cookie-line"),
        rawRequestPathQuery: sentinels.plant("raw-request-path-query"),
        responseSetCookieHeader: sentinels.plant("response-set-cookie-header"),
        responseFlatHeaderList: sentinels.plant("response-flat-header-list"),
        responseBodyToken: sentinels.plant("response-body-token"),
        responseBodyEchoedPassword: sentinels.plant("response-body-echoed-password"),
        causeConnectionString: sentinels.plant("cause-connection-string"),
        fetchAddressPassword: sentinels.plant("fetch-address-password"),
        fetchAddressQuery: sentinels.plant("fetch-address-query"),
        fetchHeadersEntry: sentinels.plant("fetch-headers-entry"),
        fetchCookieMapEntry: sentinels.plant("fetch-cookie-map-entry"),
        fetchCauseBearer: sentinels.plant("fetch-cause-bearer"),
    };
}

/** An error shaped as an HTTP client library's: the request's config, the raw request and the response, all kept on it. */
class HttpClientShapedError extends Error
{
    public readonly code: string = "ERR_BAD_REQUEST";
    public readonly config: Readonly<Record<string, unknown>>;
    public readonly request: Readonly<Record<string, unknown>>;
    public readonly response: Readonly<Record<string, unknown>>;

    public constructor(secrets: PlantedSecrets)
    {
        super(`Request failed with status code 401 for https://svc:${secrets.errorMessageAddress}@api.pay.example/v1/charges`, {
            cause: new Error(`could not record the attempt in postgres://app:${secrets.causeConnectionString}@db.internal:5432/shop`),
        });

        this.name = "HttpClientShapedError";
        this.config = {
            method: "post",
            url: `https://api.pay.example/v1/charges?api_key=${secrets.requestAddressQuery}&idempotent=1`,
            headers: {
                Accept: "application/json",
                Authorization: `Bearer ${secrets.authorizationHeader}`,
                "X-Api-Key": secrets.apiKeyHeader,
            },
            auth: { username: "svc", password: secrets.basicAuthPassword },
            data: JSON.stringify({ amount: 450, currency: "GBP", client_secret: secrets.requestBodyText }),
        };
        this.request = {
            method: "POST",
            path: `/v1/charges?token=${secrets.rawRequestPathQuery}`,
            _header: [
                "POST /v1/charges HTTP/1.1",
                "Host: api.pay.example",
                `Authorization: Basic ${secrets.rawRequestAuthorizationLine}`,
                `Cookie: sid=${secrets.rawRequestCookieLine}; theme=dark`,
                "",
                "",
            ].join("\r\n"),
        };
        this.response = {
            status: 401,
            statusText: "Unauthorized",
            headers: { "content-type": "application/json", "set-cookie": [`sid=${secrets.responseSetCookieHeader}; Path=/; HttpOnly`] },
            rawHeaders: ["Content-Type", "application/json", "Set-Cookie", `sid=${secrets.responseFlatHeaderList}; Path=/`],
            data: {
                error: "unauthorised",
                access_token: secrets.responseBodyToken,
                received: { username: "svc", password: secrets.responseBodyEchoedPassword },
            },
        };
    }
}

/** What a failed `fetch` leaves an application holding: the error with its cause, and the request's own objects. */
function failedFetchContext(secrets: PlantedSecrets): Readonly<Record<string, unknown>>
{
    return {
        error: new TypeError("fetch failed", {
            cause: Object.assign(new Error(`connect ECONNREFUSED while sending Bearer ${secrets.fetchCauseBearer}`), {
                code: "ECONNREFUSED",
                syscall: "connect",
            }),
        }),
        address: new URL(`https://svc:${secrets.fetchAddressPassword}@api.pay.example/v1/refunds?access_token=${secrets.fetchAddressQuery}`),
        headers: new Headers({ Accept: "application/json", Authorization: `Bearer ${secrets.fetchHeadersEntry}` }),
        cookies: new Map<string, string>([["theme", "dark"], ["set-cookie", `sid=${secrets.fetchCookieMapEntry}`]]),
        attempt: 2,
    };
}

describe("Secrets never reach the log (integration)", () => {
    let temporaryDirectory: string;
    let jsonLogPath: string;
    let prettyLogPath: string;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory("voltis-logging-secrets-");
        jsonLogPath = joinPath(temporaryDirectory, "app.json.log");
        prettyLogPath = joinPath(temporaryDirectory, "app.pretty.log");
    });

    afterEach(() => {
        removeTempLogDirectory(temporaryDirectory);
    });

    /** A logger writing every record to a JSON file and a pretty file, as a new app's logger would. */
    function loggerWritingBothFormats(): Logger
    {
        return new Logger({
            minimumLevel: LogLevel.DEBUG,
            defaultChannel: "app",
            transports: [
                new FileTransport({ absolutePath: jsonLogPath, formatter: new JsonFormatter() }),
                new FileTransport({ absolutePath: prettyLogPath, formatter: new PrettyFormatter({ timestampFormat: "iso" }) }),
            ],
            processors: [],
            queueMaxSize: 100,
        });
    }

    /** Logs the HTTP client error and the failed fetch, each with planted values in its message and context. */
    async function logBothFailures(logger: Logger, secrets: PlantedSecrets): Promise<void>
    {
        logger.error(
            `Payment failed via https://svc:${secrets.logMessageAddress}@api.pay.example with token=${secrets.logMessagePair}`,
            {
                orderId: 7,
                apiKey: secrets.contextField,
                customer: { name: "Ada", newPassword: secrets.contextNestedPassword },
                error: new HttpClientShapedError(secrets),
            }
        );
        logger.channel("Billing").warn("Refund request did not reach the provider", failedFetchContext(secrets));

        await logger.close();
    }

    test("with the rules a new app starts with, no planted secret is in the JSON file or the pretty file", async () => {
        const sentinels = new RedactionSentinels();
        const secrets = plantSecrets(sentinels);

        await logBothFailures(loggerWritingBothFormats(), secrets);

        sentinels.assertAbsentFromText(readFileSync(jsonLogPath, "utf8"), "the JSON log file");
        sentinels.assertAbsentFromText(readFileSync(prettyLogPath, "utf8"), "the pretty log file");
    });

    test("with masking turned off, every planted secret is in both files: each one sits where the log writes it", async () => {
        const secrets = plantSecrets(new RedactionSentinels());
        const logger = loggerWritingBothFormats().setRecordWriter(LogRecordWriter.withoutMasking());

        await logBothFailures(logger, secrets);

        const jsonLog = readFileSync(jsonLogPath, "utf8");
        const prettyLog = readFileSync(prettyLogPath, "utf8");
        const missingFromJson = Object.entries(secrets).filter(([, planted]) => jsonLog.includes(planted) === false);
        const missingFromPretty = Object.entries(secrets).filter(([, planted]) => prettyLog.includes(planted) === false);

        expect(missingFromJson.map(([placement]) => placement)).toEqual([]);
        expect(missingFromPretty.map(([placement]) => placement)).toEqual([]);
    });

    test("the masked records still say what happened: what is not secret is written as it was logged", async () => {
        const secrets = plantSecrets(new RedactionSentinels());

        await logBothFailures(loggerWritingBothFormats(), secrets);

        const [paymentLine, refundLine] = readFileSync(jsonLogPath, "utf8").split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line));
        const loggedError = paymentLine.context.error;

        expect(paymentLine.message).toBe("Payment failed via https://svc:[hidden]@api.pay.example with token=[hidden]");
        expect(paymentLine.context.orderId).toBe(7);
        expect(paymentLine.context.customer).toEqual({ name: "Ada", newPassword: "[hidden]" });
        expect(loggedError.name).toBe("HttpClientShapedError");
        expect(loggedError.message).toBe("Request failed with status code 401 for https://svc:[hidden]@api.pay.example/v1/charges");
        expect(loggedError.properties.code).toBe("ERR_BAD_REQUEST");
        expect(loggedError.properties.config.url).toBe("https://api.pay.example/v1/charges?api_key=[hidden]&idempotent=1");
        expect(loggedError.properties.config.headers).toEqual({ Accept: "application/json", Authorization: "[hidden]", "X-Api-Key": "[hidden]" });
        expect(loggedError.properties.config.auth).toEqual({ username: "svc", password: "[hidden]" });
        expect(JSON.parse(loggedError.properties.config.data)).toEqual({ amount: 450, currency: "GBP", client_secret: "[hidden]" });
        expect(loggedError.properties.request._header).toBe(
            "POST /v1/charges HTTP/1.1\r\nHost: api.pay.example\r\nAuthorization: [hidden]\r\nCookie: [hidden]\r\n\r\n"
        );
        expect(loggedError.properties.response.status).toBe(401);
        expect(loggedError.properties.response.rawHeaders).toEqual(["Content-Type", "application/json", "Set-Cookie", "[hidden]"]);
        expect(loggedError.properties.response.data).toEqual({
            error: "unauthorised",
            access_token: "[hidden]",
            received: { username: "svc", password: "[hidden]" },
        });
        expect(loggedError.cause.message).toBe("could not record the attempt in postgres://app:[hidden]@db.internal:5432/shop");

        expect(refundLine.channel).toBe("Billing");
        expect(refundLine.context.attempt).toBe(2);
        expect(refundLine.context.error.message).toBe("fetch failed");
        expect(refundLine.context.error.cause.properties).toEqual({ code: "ECONNREFUSED", syscall: "connect" });
        expect(refundLine.context.address).toBe("https://svc:[hidden]@api.pay.example/v1/refunds?access_token=[hidden]");
    });
});
