import { DangerousJsonKeyError } from "@voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";

/**
 * Thrown by {@link PrototypeSafeJson} under the `strip` action when a
 * dangerous key is found but cannot be removed — the property is
 * non-configurable because its carrier is frozen or sealed. Handing
 * the value back with the vector still in place would silently break
 * the class's one guarantee (a freeze on the SOURCE defuses nothing:
 * a polluting merge reads the source and writes the target), so the
 * value is refused instead.
 *
 * Extends {@link DangerousJsonKeyError} so `instanceof` on the family
 * keeps meaning "a dangerous key was found and the value was
 * refused", whichever action was configured.
 *
 * Only reachable through `sanitise()`: `JSON.parse` output is always
 * fresh and fully configurable, so `parse()` can never produce a
 * carrier that defeats removal.
 */
export class UnremovableJsonKeyError extends DangerousJsonKeyError
{
    public static override readonly displayName: string = "UnremovableJsonKeyError";

    public constructor(keyName: string, jsonPath: string)
    {
        super(keyName, jsonPath);

        // The base constructor writes the reject-action message; this
        // failure narrates the removal instead, so the message is
        // replaced wholesale.
        this.message =
            `The strip action found a dangerous '${keyName}' key at ${jsonPath} but could not remove ` +
            `it — the property is non-configurable (a frozen or sealed carrier), so the value cannot ` +
            `be made safe and is refused rather than returned still armed. Sanitise a mutable copy ` +
            `instead (for example structuredClone(value)), or remove the key at its source.`;
        this.name = "UnremovableJsonKeyError";
    }
}
