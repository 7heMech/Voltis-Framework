import type { StringLeafTransform } from "#voltis/modules/Utilities/StringLeafWalker/Types/StringLeafTransform";
import type { StringLeafWalkFrame } from "#voltis/modules/Utilities/StringLeafWalker/Types/StringLeafWalkFrame";
import type { StringLeafWalkOptions } from "#voltis/modules/Utilities/StringLeafWalker/Types/StringLeafWalkOptions";

/**
 * Applies a per-leaf function to every string value within a nested plain-object / array
 * structure, transforming the structure in place and returning its root. It is a small,
 * module-agnostic traversal primitive: give it any parsed value and a one-line leaf
 * function, and every string reachable through plain objects and arrays is replaced by
 * that function's result, while everything else is left exactly as it was.
 *
 * The leaf function is also given the leaf's key: the name of the object property the
 * string is the value of. A string inside an array has the key of the property that holds
 * the array, so every element of `tags: ["a", "b"]` has the key `tags`. A string that is
 * the root value, or that sits in an array no property holds, has the key `null`. And it
 * is given the leaf's path: the names of the properties from the root down to the string,
 * the last of which is its key. An array's positions are not names, so the string in
 * `{ user: { roles: ["admin"] } }` has the path `["user", "roles"]`. The path is one array
 * the walk adds a name to as it enters a property and takes the name off as it leaves, so
 * it is valid during the call only.
 *
 * `skipProperty`, when given, is asked once about each property the walk reaches, and a
 * property it answers `true` for is left as it is, with everything under it.
 *
 * The HTTP input transforms are the canonical example consumer — `TrimStrings`
 * (`leaf.trim()`, skipping a password field) and `ConvertEmptyStringsToNull`
 * (`leaf === "" ? null : leaf`) are each one walk — but the walker itself knows nothing
 * about HTTP; it is just string-leaf arithmetic over a nested structure.
 *
 * Safety contract:
 * - Only plain objects and arrays are walked into. A `File`, a `Date`, or any other
 *   non-plain object is returned untouched — a class instance or multipart file is never
 *   walked.
 * - Prototype-pollution safe. `JSON.parse` can surface `__proto__` as an own data key;
 *   writing it back through a bare assignment could reach `Object.prototype`'s setter,
 *   so the dangerous keys (`__proto__`, `constructor`, `prototype`) are written with an
 *   own-property definition rather than plain assignment.
 * - Any depth, in time that grows with the size of the structure alone. The walk keeps
 *   its own stack of the containers it is part-way through, so a deep structure cannot
 *   overflow the call stack, and the path is shared, never copied per level. Each
 *   container is walked once, so a container reached twice is not transformed twice,
 *   and a structure that holds itself does not walk forever.
 * - Values are transformed in place (the structure is mutated once) and the root is
 *   returned, so the same transformed data is visible through every accessor that shares
 *   it. A caller passing its own object will see that object mutated.
 */
export class StringLeafWalker
{
    public static readonly displayName: string = "StringLeafWalker";

    private static readonly forbiddenKeys: ReadonlySet<string> = new Set([
        "__proto__",
        "constructor",
        "prototype",
    ]);

    public static walk(value: unknown, transformLeaf: StringLeafTransform, options: StringLeafWalkOptions = {}): unknown
    {
        if (typeof value === "string")
        {
            return transformLeaf(value, null, []);
        }

        if (Array.isArray(value) || StringLeafWalker.isPlainObject(value))
        {
            StringLeafWalker.walkContainers(value, transformLeaf, options.skipProperty ?? null);
        }

        return value;
    }

    /**
     * Walks every container under `root`, depth first, transforming each string in
     * the container that holds it.
     */
    private static walkContainers(
        root: unknown[] | Record<string, unknown>,
        transformLeaf: StringLeafTransform,
        skipProperty: ((propertyName: string) => boolean) | null
    ): void
    {
        const path: string[] = [];
        const walkedContainers = new WeakSet<object>([root]);
        const frames: StringLeafWalkFrame[] = [StringLeafWalker.frameFor(root, false)];

        while (frames.length > 0)
        {
            const frame = frames[frames.length - 1] as StringLeafWalkFrame;
            const position = frame.nextPosition;

            if (position >= StringLeafWalker.sizeOf(frame))
            {
                frames.pop();

                if (frame.addedPathName)
                {
                    path.pop();
                }

                continue;
            }

            frame.nextPosition = position + 1;

            const propertyName = frame.propertyNames === null ? null : frame.propertyNames[position] as string;

            if (propertyName !== null && skipProperty !== null && skipProperty(propertyName))
            {
                continue;
            }

            const childValue = propertyName === null
                ? (frame.container as unknown[])[position]
                : (frame.container as Record<string, unknown>)[propertyName];

            if (typeof childValue === "string")
            {
                StringLeafWalker.transformChild(frame.container, position, propertyName, childValue, path, transformLeaf);

                continue;
            }

            const isChildContainer = Array.isArray(childValue) || StringLeafWalker.isPlainObject(childValue);

            if (isChildContainer === false || walkedContainers.has(childValue))
            {
                continue;
            }

            walkedContainers.add(childValue);

            if (propertyName !== null)
            {
                path.push(propertyName);
            }

            frames.push(StringLeafWalker.frameFor(childValue, propertyName !== null));
        }
    }

    /**
     * Replaces the string at `position` of an array, or under `propertyName` of an
     * object, with what the leaf function returns. An array's element keeps the path
     * of the array, which ends with the key of the property that holds it.
     */
    private static transformChild(
        container: unknown[] | Record<string, unknown>,
        position: number,
        propertyName: string | null,
        leaf: string,
        path: string[],
        transformLeaf: StringLeafTransform
    ): void
    {
        if (propertyName === null)
        {
            (container as unknown[])[position] = transformLeaf(leaf, path.at(-1) ?? null, path);

            return;
        }

        path.push(propertyName);

        const transformed = transformLeaf(leaf, propertyName, path);

        path.pop();

        const record = container as Record<string, unknown>;

        if (StringLeafWalker.forbiddenKeys.has(propertyName))
        {
            Object.defineProperty(record, propertyName, {
                value: transformed,
                writable: true,
                enumerable: true,
                configurable: true,
            });

            return;
        }

        record[propertyName] = transformed;
    }

    private static frameFor(container: unknown[] | Record<string, unknown>, addedPathName: boolean): StringLeafWalkFrame
    {
        return {
            container: container,
            propertyNames: Array.isArray(container) ? null : Object.keys(container),
            nextPosition: 0,
            addedPathName: addedPathName,
        };
    }

    private static sizeOf(frame: StringLeafWalkFrame): number
    {
        return frame.propertyNames === null ? (frame.container as unknown[]).length : frame.propertyNames.length;
    }

    private static isPlainObject(value: unknown): value is Record<string, unknown>
    {
        if (value === null || typeof value !== "object")
        {
            return false;
        }

        const prototype = Object.getPrototypeOf(value);

        // Plain object literals and `JSON.parse` results have `Object.prototype`; a
        // null-prototype record (e.g. an HTTP body view) has `null`. Anything else (File,
        // Date, a class instance) is deliberately left untouched.
        return prototype === Object.prototype || prototype === null;
    }
}
