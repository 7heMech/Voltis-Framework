import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown while a view renders when a `${…}` holds something that cannot
 * be written at that place: a plain object, a function that was not
 * called, a Promise, `true`, or, in an attribute, a `<title>` or a
 * `<textarea>`, anything that is not text or a number.
 *
 * The message says what was found, names the view and the template text
 * just before the value, and says what to write instead.
 */
export class UnrenderableValueError extends ViewError
{
    public static override readonly displayName: string = "UnrenderableValueError";

    public override readonly code = "view-unrenderable-value" as const;

    public readonly origin: string;

    public readonly nearbyText: string;

    /**
     * `found` says what the value was ("Got a function"), and `advice` is
     * the whole sentence that follows the place ("Did you forget to call
     * it?").
     */
    public constructor(found: string, advice: string, origin: string, nearbyText: string, options?: { cause?: unknown })
    {
        super(`${found} in ${origin} near ${JSON.stringify(nearbyText)}. ${advice}`, options);
        this.name = "UnrenderableValueError";
        this.origin = origin;
        this.nearbyText = nearbyText;
    }
}
