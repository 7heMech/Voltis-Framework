import type { JsonCycle } from "@voltis/modules/Http/Json/Types/JsonCycle";
import type { JsonCycleFrame } from "@voltis/modules/Http/Json/Types/JsonCycleFrame";

/**
 * Finds where a value refers back to itself, which is what makes
 * `JSON.stringify` refuse it, so the refusal can name the property.
 *
 * It walks the value exactly as `JSON.stringify` does: `toJSON(key)`
 * first, then own enumerable string keys (or every index of an array),
 * with boxed primitives as leaves and functions, symbols and
 * `undefined` dropped. Following the same order, it reaches the same
 * cycle `JSON.stringify` refused, doing no more work than it did, and
 * it runs only after that refusal, so a response that serialises pays
 * nothing.
 *
 * A cycle is a reference back to an object on the path from the root,
 * not merely a second reference to one object: a value shared by two
 * branches serialises fine and is not reported. The walk keeps its own
 * stack, so a deep value cannot overflow the call stack.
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
     * The first cycle in `value`, in `JSON.stringify`'s own order, or
     * `null` when the value has none.
     */
    public static findCycle(value: unknown): JsonCycle | null
    {
        const root = JsonCycleLocator.toSerialisedValue(value, "");

        if (JsonCycleLocator.isContainer(root) === false)
        {
            return null;
        }

        const pathsOfEnclosingContainers = new Map<object, readonly string[]>([[root, []]]);
        const frames: JsonCycleFrame[] = [JsonCycleLocator.openFrame(root, [])];

        while (frames.length > 0)
        {
            const frame = frames[frames.length - 1];

            if (frame.nextPropertyIndex === frame.propertyNames.length)
            {
                pathsOfEnclosingContainers.delete(frame.container);
                frames.pop();
                continue;
            }

            const propertyName = frame.propertyNames[frame.nextPropertyIndex];
            frame.nextPropertyIndex += 1;

            const child = JsonCycleLocator.toSerialisedValue(
                Reflect.get(frame.container, propertyName),
                propertyName
            );

            if (JsonCycleLocator.isContainer(child) === false)
            {
                continue;
            }

            const childPathSegments = [
                ...frame.pathSegments,
                JsonCycleLocator.renderSegment(propertyName, frame.isArray),
            ];
            const enclosingPathSegments = pathsOfEnclosingContainers.get(child);

            if (enclosingPathSegments !== undefined)
            {
                return {
                    path: JsonCycleLocator.renderPath(childPathSegments),
                    referencedPath: JsonCycleLocator.renderPath(enclosingPathSegments),
                };
            }

            pathsOfEnclosingContainers.set(child, childPathSegments);
            frames.push(JsonCycleLocator.openFrame(child, childPathSegments));
        }

        return null;
    }

    /**
     * The value `JSON.stringify` serialises in place of `value`: what
     * its `toJSON(key)` returns, when it has one.
     */
    private static toSerialisedValue(value: unknown, propertyName: string): unknown
    {
        if ((typeof value === "object" && value !== null) || typeof value === "bigint")
        {
            const toJsonMethod: unknown = Reflect.get(Object(value), "toJSON");

            if (typeof toJsonMethod === "function")
            {
                const serialisedValue: unknown = toJsonMethod.call(value, propertyName);
                return serialisedValue;
            }
        }

        return value;
    }

    /**
     * Whether `JSON.stringify` descends into the value: any object
     * except a boxed primitive, which it writes as the primitive.
     */
    private static isContainer(value: unknown): value is object
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        const isBoxedPrimitive = value instanceof Number
            || value instanceof String
            || value instanceof Boolean
            || value instanceof BigInt;

        return isBoxedPrimitive === false;
    }

    private static openFrame(container: object, pathSegments: readonly string[]): JsonCycleFrame
    {
        const isArray = Array.isArray(container);
        const propertyNames = isArray
            ? Array.from({ length: container.length }, (_, index) => String(index))
            : Object.keys(container);

        return { container, pathSegments, propertyNames, isArray, nextPropertyIndex: 0 };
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
