import type { HttpRequestIdConfigShape } from "@voltis/modules/Http/RequestId/Config/RequestIdConfig";
import { InvalidRequestIdConfigError } from "@voltis/modules/Http/RequestId/Errors/InvalidRequestIdConfigError";

/**
 * What the running application does with request ids, read once from the
 * `http.requestId` block of `config/http.ts`: whether the server gives
 * each request an id, and where that id is shown to the client.
 *
 * The id is a random UUID, new for every request, read as `request.id`
 * and `context.requestId`. The HTTP kernel handles the request inside the
 * logger's request-id scope, so every record logged for the request
 * carries the id (when `logging.processors.requestId` is on), sends it as
 * the `X-Request-Id` response header, and gives it to an error response,
 * so a response a visitor reports can be matched to its log records.
 *
 * A policy that gives requests no id shows none either: its two "shows"
 * answers are `false` whatever the block said.
 */
export class RequestIdPolicy
{
    /** The response header the kernel sends a request's id in. */
    public static readonly RESPONSE_HEADER: string = "X-Request-Id";

    private static readonly SETTING_NAMES: readonly (keyof HttpRequestIdConfigShape)[] = [
        "enabled",
        "responseHeader",
        "errorResponses",
    ];

    /** Whether the server gives each request an id. */
    public readonly assignsIds: boolean;

    /** Whether a response carries the request's id as its `X-Request-Id` header. */
    public readonly sendsResponseHeader: boolean;

    /** Whether an error response shows the request's id: the HTML error page and the JSON error body. */
    public readonly showsIdOnErrorResponses: boolean;

    private constructor(assignsIds: boolean, sendsResponseHeader: boolean, showsIdOnErrorResponses: boolean)
    {
        this.assignsIds = assignsIds;
        this.sendsResponseHeader = assignsIds && sendsResponseHeader;
        this.showsIdOnErrorResponses = assignsIds && showsIdOnErrorResponses;
    }

    /**
     * The policy an application gets with no `http.requestId` block:
     * every request has an id, sent as the response header and shown on
     * error responses.
     */
    public static standard(): RequestIdPolicy
    {
        return new RequestIdPolicy(true, true, true);
    }

    /**
     * The policy the `http.requestId` block describes. `undefined`, the
     * block left out, is the standard policy, and a key left out of the
     * block takes its default, which is on.
     *
     * @throws InvalidRequestIdConfigError when the block is not an
     * object, holds a key it does not have, or a value that is not a
     * boolean.
     */
    public static fromConfig(configured: unknown): RequestIdPolicy
    {
        if (configured === undefined)
        {
            return RequestIdPolicy.standard();
        }

        if (typeof configured !== "object" || configured === null || Array.isArray(configured))
        {
            throw new InvalidRequestIdConfigError(
                "it must be an object, such as { enabled: true, responseHeader: true, errorResponses: true }."
            );
        }

        const knownSettingNames: readonly string[] = RequestIdPolicy.SETTING_NAMES;

        for (const settingName of Object.keys(configured))
        {
            if (knownSettingNames.includes(settingName) === false)
            {
                throw new InvalidRequestIdConfigError(
                    `it has no setting named ${JSON.stringify(settingName)}. Its settings are ${knownSettingNames.join(", ")}.`
                );
            }
        }

        const block = configured as Readonly<Record<string, unknown>>;

        return new RequestIdPolicy(
            RequestIdPolicy.readSetting(block, "enabled"),
            RequestIdPolicy.readSetting(block, "responseHeader"),
            RequestIdPolicy.readSetting(block, "errorResponses")
        );
    }

    /**
     * The id for a request the server is about to hand to the kernel: a
     * new UUID, or `null` when requests are given none.
     */
    public newRequestId(): string | null
    {
        return this.assignsIds ? crypto.randomUUID() : null;
    }

    private static readSetting(block: Readonly<Record<string, unknown>>, settingName: keyof HttpRequestIdConfigShape): boolean
    {
        // Read as an own property only, so a name on Object.prototype is
        // never taken for a setting the block holds.
        const configuredValue: unknown = Object.hasOwn(block, settingName) ? block[settingName] : undefined;

        if (configuredValue === undefined)
        {
            return true;
        }

        if (typeof configuredValue !== "boolean")
        {
            throw new InvalidRequestIdConfigError(
                `'${settingName}' must be true or false, but got ${RequestIdPolicy.describe(configuredValue)}.`
            );
        }

        return configuredValue;
    }

    private static describe(configuredValue: unknown): string
    {
        return typeof configuredValue === "string" ? JSON.stringify(configuredValue) : String(configuredValue);
    }
}
