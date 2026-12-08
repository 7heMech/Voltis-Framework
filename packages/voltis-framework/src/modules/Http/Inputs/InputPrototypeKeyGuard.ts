import { UnsafeInputKeyException } from "@voltis/modules/Http/Exceptions/UnsafeInputKeyException";
import type { RequestInputSurface } from "@voltis/modules/Http/Enums/RequestInputSurface";
import { DangerousJsonKeyError } from "@voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";
import { PrototypeSafeJson } from "@voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";

/**
 * Refuses request input that holds a key able to change an object's
 * prototype, as each view of the input is built and before anything
 * else sees it. The parsed JSON body (`HttpRequestBody`), the expanded
 * form body (`BodyInputs`) and the expanded query string
 * (`QueryInputs`) each pass through it once, as they are built: before
 * any input transform runs on them and before they are frozen.
 *
 * The check is `PrototypeSafeJson`'s, under its `reject` action: an own
 * `__proto__` key anywhere in the input, or a `constructor` key whose
 * object value holds a `prototype` key. It only reads, so a frozen or a
 * null-prototype structure is checked as it is. A refusal is an
 * `UnsafeInputKeyException` (400). An XML body never reaches this
 * guard: its parser refuses `__proto__`, `constructor` and `prototype`
 * elements itself, as a malformed body.
 */
export class InputPrototypeKeyGuard
{
    public static refuseDangerousKeys(input: unknown, surface: RequestInputSurface): void
    {
        try
        {
            PrototypeSafeJson.sanitise(input);
        }
        catch (error)
        {
            if (error instanceof DangerousJsonKeyError)
            {
                throw new UnsafeInputKeyException(error, surface);
            }

            throw error;
        }
    }
}
