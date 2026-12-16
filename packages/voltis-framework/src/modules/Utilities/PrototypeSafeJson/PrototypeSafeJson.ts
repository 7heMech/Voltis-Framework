import { DangerousJsonKeyError } from "#voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";
import { UnremovableJsonKeyError } from "#voltis/modules/Utilities/PrototypeSafeJson/Errors/UnremovableJsonKeyError";
import type { SanitiseStep } from "#voltis/modules/Utilities/PrototypeSafeJson/Types/SanitiseStep";

/**
 * What to do with a prototype-pollution vector when one is found:
 * `reject` throws {@link DangerousJsonKeyError} (the default — inbound
 * data that carries one is refused loudly), `strip` deletes the key
 * and keeps the rest of the value (for reading stored data that must
 * stay readable even when it contains one). A key strip cannot remove
 * — non-configurable on a frozen or sealed carrier — throws
 * {@link UnremovableJsonKeyError}: a still-armed value is never
 * returned as sanitised.
 */
export type DangerousKeyAction = "reject" | "strip";

export type PrototypeSafeJsonOptions = {
    /** Defaults to `reject`. */
    readonly dangerousKeys?: DangerousKeyAction;
};

/**
 * The framework's one answer to JSON prototype pollution — parse and
 * sanitise plain-data structures so the two pollution vectors can
 * never travel onward:
 *
 *   - an own `__proto__` key, and
 *   - a `constructor` key whose object value owns a `prototype` key.
 *
 * The mechanism matters: `JSON.parse` creates such keys as inert OWN
 * data properties, and the danger is the key EXISTING at all — it
 * detonates later, inside any innocent `Object.assign` or deep-merge
 * ([[Set]] on `__proto__` fires the inherited setter; a recursive
 * merge through `constructor.prototype` writes into
 * `Object.prototype`). Code receiving the value cannot be trusted to
 * merge carefully, so the only complete protection is refusing or
 * removing the key at the boundary. Rebuilding with null prototypes
 * was considered and rejected: it protects reads within the rebuilt
 * graph but leaves the own key as a loaded gun for the next merge.
 *
 * An innocent `constructor` key with a non-object value (for example
 * `"constructor": "MyClass"`), or a `prototype` key anywhere on its
 * own, is ordinary data and passes untouched — only the genuinely
 * dangerous shapes are acted on.
 *
 * `parse()` is the drop-in `JSON.parse` for untrusted text;
 * `sanitise()` covers structures a third-party library already parsed
 * (it walks IN PLACE and returns the same reference, with a cycle
 * guard so non-JSON object graphs cannot walk forever). Both walk any
 * depth `JSON.parse` accepts, since the walk keeps its own stack. First
 * adopter: the Database module's json / jsonb column parsers, which
 * strip — stored rows must stay readable, and a planted document must
 * not be able to break reads. Inbound-request surfaces should prefer
 * the `reject` default and answer with their transport's own failure.
 */
export class PrototypeSafeJson
{
    public static parse<ValueType = unknown>(jsonText: string, options: PrototypeSafeJsonOptions = {}): ValueType
    {
        return PrototypeSafeJson.sanitise(JSON.parse(jsonText), options) as ValueType;
    }

    public static sanitise<ValueType>(value: ValueType, options: PrototypeSafeJsonOptions = {}): ValueType
    {
        PrototypeSafeJson.sanitiseInPlace(value, options.dangerousKeys ?? "reject");

        return value;
    }

    /**
     * Walks every object and array under `root`, depth first, acting on
     * each dangerous key as it is reached. The walk keeps its own stack
     * rather than calling itself, so a document nested deeper than the
     * call stack allows, which `JSON.parse` reads, is sanitised as any
     * other. Each object is walked once, so a non-JSON graph that holds
     * itself does not walk forever.
     */
    private static sanitiseInPlace(root: unknown, action: DangerousKeyAction): void
    {
        if (root === null || typeof root !== "object")
        {
            return;
        }

        const visitedObjects = new WeakSet<object>([root]);
        const objectsToVisit: SanitiseStep[] = [{ value: root, jsonPath: "$" }];

        while (objectsToVisit.length > 0)
        {
            const { value, jsonPath } = objectsToVisit.pop() as SanitiseStep;

            if (Array.isArray(value) === false)
            {
                PrototypeSafeJson.actOnDangerousKeysOf(value as Record<string, unknown>, action, jsonPath);
            }

            // Pushed last to first, so they are visited first to last, as a
            // reading of the document would find them. A path is written only
            // for an object or an array pushed, never for a string or a number.
            if (Array.isArray(value))
            {
                for (let elementIndex = value.length - 1; elementIndex >= 0; elementIndex -= 1)
                {
                    PrototypeSafeJson.pushUnvisited(objectsToVisit, visitedObjects, value[elementIndex], jsonPath, elementIndex);
                }

                continue;
            }

            const record = value as Record<string, unknown>;
            const propertyKeys = Object.keys(record);

            for (let keyIndex = propertyKeys.length - 1; keyIndex >= 0; keyIndex -= 1)
            {
                const propertyKey = propertyKeys[keyIndex] as string;

                PrototypeSafeJson.pushUnvisited(objectsToVisit, visitedObjects, record[propertyKey], jsonPath, propertyKey);
            }
        }
    }

    /**
     * Adds `childValue`, held at `positionOrKey` of its parent, to the
     * objects still to visit, when it is an object or an array not yet
     * visited.
     */
    private static pushUnvisited(
        objectsToVisit: SanitiseStep[],
        visitedObjects: WeakSet<object>,
        childValue: unknown,
        parentJsonPath: string,
        positionOrKey: number | string
    ): void
    {
        if (childValue === null || typeof childValue !== "object" || visitedObjects.has(childValue))
        {
            return;
        }

        visitedObjects.add(childValue);
        const pathStep = typeof positionOrKey === "number" ? `[${positionOrKey}]` : `.${positionOrKey}`;

        objectsToVisit.push({ value: childValue, jsonPath: `${parentJsonPath}${pathStep}` });
    }

    private static actOnDangerousKeysOf(record: Record<string, unknown>, action: DangerousKeyAction, jsonPath: string): void
    {
        if (Object.hasOwn(record, "__proto__"))
        {
            PrototypeSafeJson.actOnDangerousKey(record, "__proto__", action, jsonPath);
        }

        if (PrototypeSafeJson.hasDangerousConstructorKey(record))
        {
            PrototypeSafeJson.actOnDangerousKey(record, "constructor", action, jsonPath);
        }
    }

    /**
     * Dangerous only in the shape a polluting merge exploits: an OWN
     * `constructor` key whose object value itself OWNS `prototype`.
     * `Object.hasOwn` keeps the inherited `constructor` every object
     * carries from ever matching.
     */
    private static hasDangerousConstructorKey(record: Record<string, unknown>): boolean
    {
        if (Object.hasOwn(record, "constructor") === false)
        {
            return false;
        }

        const constructorValue = record["constructor"];

        return constructorValue !== null
            && typeof constructorValue === "object"
            && Object.hasOwn(constructorValue, "prototype");
    }

    private static actOnDangerousKey(
        record: Record<string, unknown>,
        keyName: string,
        action: DangerousKeyAction,
        jsonPath: string
    ): void
    {
        if (action === "reject")
        {
            throw new DangerousJsonKeyError(keyName, jsonPath);
        }

        // [[Delete]] reports failure as `false` (a frozen or sealed
        // carrier makes the property non-configurable) — refuse loudly
        // rather than return the value with the vector still armed.
        if (Reflect.deleteProperty(record, keyName) === false)
        {
            throw new UnremovableJsonKeyError(keyName, jsonPath);
        }
    }
}
