import type { JsonCycle } from "#voltis/modules/Http/Json/Types/JsonCycle";
import type { JsonCycleFrame } from "#voltis/modules/Http/Json/Types/JsonCycleFrame";

/**
 * Finds where a value refers back to itself, which is what makes
 * `JSON.stringify` refuse it, so the refusal can name the property.
 *
 * It takes the serialisation's own steps, in its order: each property
 * read once; `toJSON(key)` called on any object, function or BigInt
 * that has one; an object's own enumerable string keys listed, or an
 * array's indices counted to its length; a boxed primitive told by the
 * primitive it holds, never by its prototype, a number or string then
 * coerced as the serialisation coerces it and a boolean read as its
 * value; functions, symbols and `undefined` dropped. And it stops
 * where the serialisation stopped: at a reference back to an enclosing
 * value, which it reports, or at a BigInt, which `JSON.stringify`
 * refused before meeting any cycle, so it reports none. So for a value
 * that reads the same each time it is read, the walk does no more work
 * than the serialisation did before failing, however large or endless
 * the value is beyond that point; and it runs only after that failure,
 * so a response that serialises pays nothing. A `toJSON()`, getter or
 * coercion that throws stops the walk with its error, as it stopped the
 * serialisation.
 *
 * A cycle is a reference back to an object on the path from the root,
 * not merely a second reference to one object: a value shared by two
 * branches serialises fine and is not reported. The walk keeps its own
 * stack, holding one segment of the path per frame, so a deep value
 * cannot overflow the call stack, and the path it holds grows with the
 * value's depth, never its square.
 *
 * Paths are JSONPaths (`$.posts[0].author`). Property names can
 * themselves be data, so each is capped, and any name that is not a
 * plain identifier is written as a quoted, escaped string. Values never
 * appear.
 */
export class JsonCycleLocator
{
    // Code points of one property name kept in a rendered path.
    private static readonly MAXIMUM_NAME_CODE_POINTS: number = 64;

    // Segments kept from each end of a rendered path that runs deeper.
    private static readonly RENDERED_SEGMENTS_PER_END: number = 12;

    private static readonly IDENTIFIER_NAME: RegExp = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

    // Characters a quoted JSON string leaves raw that can still disturb
    // a log line or a terminal: DEL, the C1 controls and the two
    // Unicode line terminators.
    private static readonly UNSAFE_IN_QUOTED_NAME: RegExp = /[\u007F-\u009F\u2028\u2029]/g;

    /**
     * The cycle `JSON.stringify` refused `value` for, or `null` when it
     * refused it for a BigInt before meeting any cycle, or would not
     * refuse it at all.
     */
    public static findCycle(value: unknown): JsonCycle | null
    {
        const root = JsonCycleLocator.toSerialisedValue(value, "");

        if (JsonCycleLocator.isContainer(root) === false)
        {
            return null;
        }

        // Each container on the current path, with the index of its frame.
        const depthsOfEnclosingContainers = new Map<object, number>([[root, 0]]);
        const frames: JsonCycleFrame[] = [JsonCycleLocator.openFrame(root, "")];

        while (frames.length > 0)
        {
            const frame = frames[frames.length - 1];

            if (frame.nextPropertyIndex === JsonCycleLocator.propertyCountOf(frame))
            {
                depthsOfEnclosingContainers.delete(frame.container);
                frames.pop();
                continue;
            }

            const propertyName = JsonCycleLocator.propertyNameAt(frame, frame.nextPropertyIndex);
            frame.nextPropertyIndex += 1;

            const child = JsonCycleLocator.toSerialisedValue(
                Reflect.get(frame.container, propertyName),
                propertyName
            );

            if (typeof child === "bigint")
            {
                return null;
            }

            if (JsonCycleLocator.isContainer(child) === false)
            {
                continue;
            }

            const childSegment = JsonCycleLocator.renderSegment(propertyName, frame.kind === "array");
            const enclosingDepth = depthsOfEnclosingContainers.get(child);

            if (enclosingDepth !== undefined)
            {
                return {
                    path: JsonCycleLocator.renderPath([
                        ...JsonCycleLocator.segmentsTo(frames, frames.length - 1),
                        childSegment,
                    ]),
                    referencedPath: JsonCycleLocator.renderPath(JsonCycleLocator.segmentsTo(frames, enclosingDepth)),
                };
            }

            depthsOfEnclosingContainers.set(child, frames.length);
            frames.push(JsonCycleLocator.openFrame(child, childSegment));
        }

        return null;
    }

    /**
     * The value `JSON.stringify` writes in place of `value`: what its
     * `toJSON(key)` returns, for an object, a function or a BigInt that
     * has one, with a boxed primitive then unwrapped.
     */
    private static toSerialisedValue(value: unknown, propertyName: string): unknown
    {
        if ((typeof value === "object" && value !== null) || typeof value === "function" || typeof value === "bigint")
        {
            // Read with the value itself as the receiver, as the
            // serialisation reads it, a BigInt included.
            const toJsonMethod: unknown = Reflect.get(Object(value), "toJSON", value);

            if (typeof toJsonMethod === "function")
            {
                const serialisedValue: unknown = toJsonMethod.call(value, propertyName);
                return JsonCycleLocator.unboxed(serialisedValue);
            }
        }

        return JsonCycleLocator.unboxed(value);
    }

    /**
     * A boxed primitive as `JSON.stringify` unwraps it: a number or a
     * string through the same coercion, so its own `valueOf()` or
     * `toString()` runs as it ran there, and a boolean or a BigInt read
     * as its value.
     *
     * A boxed primitive is told by the primitive it holds, as the
     * serialisation tells it, never by its prototype: an object that
     * only inherits a wrapper's prototype is walked as an object, and a
     * boxed primitive made in another realm is unwrapped. An array never
     * holds one, so it is passed over without a check.
     */
    private static unboxed(value: unknown): unknown
    {
        if (typeof value !== "object" || value === null || Array.isArray(value))
        {
            return value;
        }

        if (JsonCycleLocator.holdsPrimitive(Number.prototype.valueOf, value))
        {
            return Number(value);
        }
        else if (JsonCycleLocator.holdsPrimitive(String.prototype.valueOf, value))
        {
            return String(value);
        }
        else if (JsonCycleLocator.holdsPrimitive(Boolean.prototype.valueOf, value))
        {
            return Boolean.prototype.valueOf.call(value);
        }
        else if (JsonCycleLocator.holdsPrimitive(BigInt.prototype.valueOf, value))
        {
            return BigInt.prototype.valueOf.call(value);
        }

        return value;
    }

    /**
     * Whether `value` holds the primitive a wrapper's own `valueOf` reads.
     * That `valueOf` reads it from the object itself, runs no code of the
     * value's, and refuses an object that holds none with a `TypeError`.
     */
    private static holdsPrimitive(wrapperValueOf: () => unknown, value: object): boolean
    {
        try
        {
            Reflect.apply(wrapperValueOf, value, []);
            return true;
        }
        catch (brandCheckError)
        {
            if (brandCheckError instanceof TypeError)
            {
                return false;
            }

            throw brandCheckError;
        }
    }

    /** Whether `JSON.stringify` descends into the value: any object, once a boxed primitive is unwrapped. */
    private static isContainer(value: unknown): value is object
    {
        return typeof value === "object" && value !== null;
    }

    private static openFrame(container: object, segment: string): JsonCycleFrame
    {
        if (Array.isArray(container))
        {
            return { kind: "array", container, segment, length: JsonCycleLocator.lengthOf(container), nextPropertyIndex: 0 };
        }

        return { kind: "object", container, segment, propertyNames: Object.keys(container), nextPropertyIndex: 0 };
    }

    /**
     * An array's length as the serialisation reads it, through
     * `ToLength`, so a proxy reporting a length that is no whole number
     * is walked exactly as far as it was serialised.
     */
    private static lengthOf(array: object): number
    {
        // Unary plus is ToNumber, which ToLength applies: unlike Number(),
        // it refuses a BigInt, as the serialisation did.
        const length = Math.trunc(+Reflect.get(array, "length"));

        if (Number.isNaN(length) || length <= 0)
        {
            return 0;
        }

        return Math.min(length, Number.MAX_SAFE_INTEGER);
    }

    private static propertyCountOf(frame: JsonCycleFrame): number
    {
        return frame.kind === "array" ? frame.length : frame.propertyNames.length;
    }

    private static propertyNameAt(frame: JsonCycleFrame, propertyIndex: number): string
    {
        return frame.kind === "array" ? String(propertyIndex) : frame.propertyNames[propertyIndex];
    }

    /** The segments of the path to the container whose frame is at `depth`: one per frame below the root's. */
    private static segmentsTo(frames: readonly JsonCycleFrame[], depth: number): string[]
    {
        return frames.slice(1, depth + 1).map((frame) => frame.segment);
    }

    private static renderSegment(propertyName: string, isArrayIndex: boolean): string
    {
        if (isArrayIndex)
        {
            return `[${propertyName}]`;
        }

        const codePoints = Array.from(propertyName);
        const cappedName = codePoints.length > JsonCycleLocator.MAXIMUM_NAME_CODE_POINTS
            ? codePoints.slice(0, JsonCycleLocator.MAXIMUM_NAME_CODE_POINTS).join("") + "…"
            : propertyName;

        if (JsonCycleLocator.IDENTIFIER_NAME.test(cappedName))
        {
            return `.${cappedName}`;
        }

        const quotedName = JSON.stringify(cappedName).replace(
            JsonCycleLocator.UNSAFE_IN_QUOTED_NAME,
            (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
        );

        return `[${quotedName}]`;
    }

    private static renderPath(pathSegments: readonly string[]): string
    {
        const segmentsPerEnd = JsonCycleLocator.RENDERED_SEGMENTS_PER_END;

        if (pathSegments.length <= segmentsPerEnd * 2)
        {
            return "$" + pathSegments.join("");
        }

        return "$" + pathSegments.slice(0, segmentsPerEnd).join("")
            + "…" + pathSegments.slice(-segmentsPerEnd).join("");
    }
}
