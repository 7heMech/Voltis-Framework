import type { EmptyJsonValueKind } from "@voltis/modules/Http/Json/Types/EmptyJsonValueKind";

/**
 * Thrown by `response.json()` when `JSON.stringify` writes nothing for
 * the value: `undefined`, a function, a symbol, or a value whose
 * `toJSON()` returned one of them. The response would declare JSON and
 * send an empty body, which no client can parse, so the value is
 * refused before the status, body or headers change.
 *
 * The usual cause is a handler passing a value it never set: a missing
 * return, a field nothing loaded, or a function passed uncalled.
 * `valueKind` names which of those kinds arrived, never the value.
 *
 * This is a programmer error, not an HTTP-status response, so it
 * extends `Error` directly rather than `HttpException`: the default
 * handler logs it in full and answers with a generic 500.
 */
export class EmptyJsonResponseError extends Error
{
    public static readonly displayName: string = "EmptyJsonResponseError";

    private static readonly VALUE_DESCRIPTIONS: Readonly<Record<EmptyJsonValueKind, string>> = {
        "undefined": "undefined",
        "function": "a function",
        "symbol": "a symbol",
        "to-json-result": "a value whose toJSON() returned undefined, a function or a symbol",
    };

    public readonly code = "http-response-empty-json" as const;

    public readonly valueKind: EmptyJsonValueKind;

    public constructor(valueKind: EmptyJsonValueKind, options?: { cause?: unknown })
    {
        super(
            `response.json() was given ${EmptyJsonResponseError.VALUE_DESCRIPTIONS[valueKind]}, which JSON.stringify ` +
            "writes as nothing, so the response would declare JSON and send an empty body that no client can parse. " +
            "Pass the value the response should carry, null for an empty JSON value, or use response.noContent() " +
            "for a response with no body.",
            options as ErrorOptions | undefined
        );
        this.name = "EmptyJsonResponseError";
        this.valueKind = valueKind;
    }
}
