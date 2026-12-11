import { InvalidErrorViewMappingError } from "#voltis/modules/Http/ExceptionHandling/Errors/InvalidErrorViewMappingError";
import type { ErrorViewClass } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewClass";
import type { ErrorViewDefinitions } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewDefinitions";

/**
 * The error views an application mapped to statuses, checked when they
 * are declared, which is at boot. It answers which view, if any, an
 * error of a given status is rendered with.
 */
export class ErrorViewMap
{
    public static readonly displayName: string = "ErrorViewMap";

    /** The key of the view used for a status with no view of its own. */
    public static readonly DEFAULT_KEY: string = "default";

    private static readonly LOWEST_ERROR_STATUS: number = 400;
    private static readonly HIGHEST_ERROR_STATUS: number = 599;

    // A status written the one way a whole number is written, so "0404",
    // "404.0" and "4e2" are not read as 404.
    private static readonly PLAIN_WHOLE_NUMBER: RegExp = /^[1-9][0-9]*$/;

    private readonly viewsByKey: ReadonlyMap<string, ErrorViewClass>;

    private constructor(viewsByKey: ReadonlyMap<string, ErrorViewClass>)
    {
        this.viewsByKey = viewsByKey;
    }

    /** A map with no view in it: every error is rendered with the built-in page. */
    public static empty(): ErrorViewMap
    {
        return new ErrorViewMap(new Map());
    }

    /**
     * This map with `definitions` added. Each key must be `default` or a
     * status from 400 to 599 written as a plain whole number, each value
     * a class, and no key one this map already holds; anything else
     * throws `InvalidErrorViewMappingError`.
     */
    public with(definitions: ErrorViewDefinitions): ErrorViewMap
    {
        const viewsByKey = new Map(this.viewsByKey);

        for (const mappingKey of Object.keys(definitions))
        {
            const viewClass: unknown = (definitions as Readonly<Record<string, unknown>>)[mappingKey];

            ErrorViewMap.refuseUnusableKey(mappingKey);

            if (typeof viewClass !== "function")
            {
                throw new InvalidErrorViewMappingError(
                    mappingKey,
                    "its value must be a view class, such as NotFoundView, and never an instance of one."
                );
            }

            if (viewsByKey.has(mappingKey))
            {
                throw new InvalidErrorViewMappingError(mappingKey, "it is mapped more than once.");
            }

            viewsByKey.set(mappingKey, viewClass as ErrorViewClass);
        }

        return new ErrorViewMap(viewsByKey);
    }

    /**
     * The view an error of `status` is rendered with: the one mapped to
     * that status, else the one under `default`, else `null`, which means
     * the built-in page.
     */
    public viewFor(status: number): ErrorViewClass | null
    {
        return this.viewsByKey.get(String(status)) ?? this.viewsByKey.get(ErrorViewMap.DEFAULT_KEY) ?? null;
    }

    private static refuseUnusableKey(mappingKey: string): void
    {
        if (mappingKey === ErrorViewMap.DEFAULT_KEY)
        {
            return;
        }

        const status = Number(mappingKey);
        const isAnErrorStatus = ErrorViewMap.PLAIN_WHOLE_NUMBER.test(mappingKey)
            && status >= ErrorViewMap.LOWEST_ERROR_STATUS
            && status <= ErrorViewMap.HIGHEST_ERROR_STATUS;

        if (isAnErrorStatus === false)
        {
            throw new InvalidErrorViewMappingError(
                mappingKey,
                `its key must be 'default' or a status from ${ErrorViewMap.LOWEST_ERROR_STATUS} to ` +
                `${ErrorViewMap.HIGHEST_ERROR_STATUS}, written as a whole number.`
            );
        }
    }
}
