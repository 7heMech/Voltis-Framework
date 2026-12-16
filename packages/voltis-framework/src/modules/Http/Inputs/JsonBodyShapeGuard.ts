import { InputLimitExceededException } from "#voltis/modules/Http/Exceptions/InputLimitExceededException";
import type { JsonBodyLimits } from "#voltis/modules/Http/Inputs/Types/JsonBodyLimits";
import type { JsonShapeStep } from "#voltis/modules/Http/Inputs/Types/JsonShapeStep";

/**
 * Refuses a parsed JSON request body that nests deeper, or holds more
 * values, than the `http.jsonBody` limits allow, before anything else
 * walks it: the prototype-key check, the input transforms, the freeze
 * and the handler each go through every value, so a body inside the
 * byte limit could otherwise hold the server's one thread for as long
 * as those walks take. A refusal is an `InputLimitExceededException`, a
 * `MalformedInputException` (400) naming the setting and its value.
 *
 * The check walks with a stack of its own, never by calling itself, so
 * a body nested deeper than the call stack allows, which `JSON.parse`
 * reads, is refused rather than overflowing. It stops at the first
 * value past a limit, so a refused body costs no more than the limit
 * it broke.
 */
export class JsonBodyShapeGuard
{
    public static readonly displayName: string = "JsonBodyShapeGuard";

    /** How deeply a body's arrays and objects may nest unless `http.jsonBody.maxDepth` says otherwise. */
    public static readonly DEFAULT_MAX_DEPTH: number = 64;

    /** How many values a body may hold unless `http.jsonBody.maxValues` says otherwise. */
    public static readonly DEFAULT_MAX_VALUES: number = 100_000;

    /** One guard at the default limits, shared, since a guard holds nothing that changes. */
    private static readonly STANDARD_GUARD: JsonBodyShapeGuard = new JsonBodyShapeGuard();

    private readonly maxDepth: number;
    private readonly maxValues: number;

    public constructor(limits: Partial<JsonBodyLimits> = {})
    {
        this.maxDepth = limits.maxDepth ?? JsonBodyShapeGuard.DEFAULT_MAX_DEPTH;
        this.maxValues = limits.maxValues ?? JsonBodyShapeGuard.DEFAULT_MAX_VALUES;
    }

    /** The guard at the default limits, which a request built with no other uses. */
    public static standard(): JsonBodyShapeGuard
    {
        return JsonBodyShapeGuard.STANDARD_GUARD;
    }

    /**
     * Throw `InputLimitExceededException` when `parsedBody`, what `JSON.parse`
     * made of a request body, nests deeper or holds more values than the
     * limits allow.
     */
    public refuseOversizedShape(parsedBody: unknown): void
    {
        if (JsonBodyShapeGuard.isContainer(parsedBody) === false)
        {
            return;
        }

        this.refuseDepth(1);

        let valueCount = 1;
        const containersToRead: JsonShapeStep[] = [{ container: parsedBody, depth: 1 }];

        while (containersToRead.length > 0)
        {
            const { container, depth } = containersToRead.pop() as JsonShapeStep;
            const children = Array.isArray(container) ? container : Object.values(container);

            for (const child of children)
            {
                valueCount += 1;

                if (valueCount > this.maxValues)
                {
                    throw new InputLimitExceededException(
                        `The request body holds more than ${this.maxValues} values, the 'http.jsonBody.maxValues' limit.`,
                        "http.jsonBody.maxValues",
                        this.maxValues,
                        { clientMessage: "The request body holds more values than this server accepts." }
                    );
                }

                if (JsonBodyShapeGuard.isContainer(child))
                {
                    this.refuseDepth(depth + 1);
                    containersToRead.push({ container: child, depth: depth + 1 });
                }
            }
        }
    }

    private refuseDepth(depth: number): void
    {
        if (depth <= this.maxDepth)
        {
            return;
        }

        throw new InputLimitExceededException(
            `The request body nests arrays and objects more than ${this.maxDepth} deep, the 'http.jsonBody.maxDepth' limit.`,
            "http.jsonBody.maxDepth",
            this.maxDepth,
            { clientMessage: "The request body nests arrays and objects more deeply than this server accepts." }
        );
    }

    /** Whether `value` is an array or an object, the only containers `JSON.parse` makes. */
    private static isContainer(value: unknown): value is unknown[] | Record<string, unknown>
    {
        return typeof value === "object" && value !== null;
    }
}
