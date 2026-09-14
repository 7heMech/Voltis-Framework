import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { PaginationOptionError } from "@voltis/modules/Pagination/Errors/PaginationOptionError";
import { PageFieldGuards } from "@voltis/modules/Pagination/Internal/PageFieldGuards";
import { KeysetPageUrlBuilder } from "@voltis/modules/Pagination/Links/KeysetPageUrlBuilder";
import { OffsetPageUrlBuilder } from "@voltis/modules/Pagination/Links/OffsetPageUrlBuilder";
import type { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import { KeysetPageRequest } from "@voltis/modules/Pagination/Request/KeysetPageRequest";
import { OffsetPageRequest } from "@voltis/modules/Pagination/Request/OffsetPageRequest";
import type { KeysetPageRequestOptions } from "@voltis/modules/Pagination/Request/Types/KeysetPageRequestOptions";
import type { OffsetPageRequestOptions } from "@voltis/modules/Pagination/Request/Types/OffsetPageRequestOptions";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
import type { PaginationParameterNames } from "@voltis/modules/Pagination/Types/PaginationParameterNames";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { humaniseAttribute } from "@voltis/modules/Validation/Helpers/messageFormatter";
import { v } from "@voltis/modules/Validation/Helpers/v";

/** The size a request gets when it names none, and the most it may name — both resolved from the call and the settings. */
type SizeBounds = {
    readonly defaultSize: number;
    readonly maxSize: number;
};

/**
 * Reads how a request asks for a page — its page, size, after and
 * before parameters — against the app's pagination settings, and hands
 * back a request object that links the page once it is built.
 *
 * The contract, in the order it is judged:
 *  - The call's options come first and are refused with
 *    `PaginationOptionError`: a `defaultSize` or `maxSize` that is not
 *    a positive whole number, a `defaultSize` above `maxSize`, a
 *    `maxLinkWindow` that is neither a positive whole number nor
 *    `null`, a parameter rename that is empty, duplicated or a
 *    prototype key, a bad link option. A developer's option is never a
 *    client error, so none of these is a 4xx.
 *  - Empty means absent, uniformly: a parameter the request does not
 *    fill (`request.query.filled` — absent, or present with an empty
 *    value) takes its default — the resolved size, page 1, no cursor —
 *    and is never validated. Only the first value of a repeated key is
 *    read.
 *  - A filled number is validated by `request.query.as` with the
 *    framework's own rules — `v.number().integer().between(1, ceiling)`
 *    — so a bad value is the ordinary 422 `ValidationException` keyed
 *    by the parameter name, carrying the rule messages (they
 *    accumulate: one value can earn two). The coercion is
 *    `request.query.as`'s and nothing more: `0x10`, `1e1`, `+5` and
 *    padded digits are numbers.
 *  - The page ceiling is `floor(MAX_SAFE_INTEGER / size)`, so a page's
 *    window end — `page × size`, the position `to` reports — is always
 *    a safe integer.
 *  - Cursors are read raw and branded `Cursor`: a token's validity is
 *    the cursor codec's business, never a shape question. `after` and
 *    `before` together are a 422 keyed on `before` — a page is walked
 *    in one direction.
 */
export class PaginationRequestReader
{
    public static readonly displayName: string = "PaginationRequestReader";

    private static readonly DEFAULT_PARAMETER_NAMES: PaginationParameterNames = {
        page: "page",
        size: "size",
        after: "after",
        before: "before",
    };

    // A rename that would read or write through `Object.prototype`
    // wherever a parameter map is keyed by it — refused outright.
    private static readonly PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

    private readonly settings: PaginationSettings;

    public constructor(settings: PaginationSettings)
    {
        this.settings = settings;
    }

    /**
     * Whether `candidate` is an `HttpRequest` — judged STRUCTURALLY,
     * never by `instanceof`, because class identity diverges across
     * bundle copies and this guard sits on surfaces that accept either
     * a request or an options bag. The `url` and `query` accessors ARE
     * evaluated — they are memoised getters the link builder reads
     * moments later anyway — and no options bag carries a `url` object
     * with a `fullWithQuery` method beside a `query` object with `as`.
     */
    public static isHttpRequest(candidate: unknown): candidate is HttpRequest
    {
        if (typeof candidate !== "object" || candidate === null)
        {
            return false;
        }

        if (("url" in candidate) === false || ("query" in candidate) === false)
        {
            return false;
        }

        return PaginationRequestReader.hasMethod(candidate.url, "fullWithQuery")
            && PaginationRequestReader.hasMethod(candidate.query, "as");
    }

    public async readKeyset(request: HttpRequest, options: KeysetPageRequestOptions = {}): Promise<KeysetPageRequest>
    {
        const parameters = PaginationRequestReader.resolveParameterNames(["size", "after", "before"], options.parameters);
        const sizeBounds = this.resolveSizeBounds(options);
        const urlBuilder = new KeysetPageUrlBuilder(request, parameters, options.links);

        const size = await PaginationRequestReader.readSize(request, parameters.size, sizeBounds);
        const after = PaginationRequestReader.readCursor(request, parameters.after);
        const before = PaginationRequestReader.readCursor(request, parameters.before);

        if (after !== null && before !== null)
        {
            throw new ValidationException({
                [parameters.before]: [
                    `The ${humaniseAttribute(parameters.before)} field cannot be combined with the ` +
                    `${humaniseAttribute(parameters.after)} field: a page is walked in one direction.`,
                ],
            });
        }

        return new KeysetPageRequest({ size, after, before, parameters }, urlBuilder);
    }

    public async readOffset(request: HttpRequest, options: OffsetPageRequestOptions = {}): Promise<OffsetPageRequest>
    {
        const parameters = PaginationRequestReader.resolveParameterNames(["page", "size"], options.parameters);
        const sizeBounds = this.resolveSizeBounds(options);
        const withTotal = PaginationRequestReader.resolveWithTotal(options.withTotal);
        const maxLinkWindow = this.resolveMaxLinkWindow(options.maxLinkWindow);
        const urlBuilder = new OffsetPageUrlBuilder(request, parameters, maxLinkWindow, options.links);

        const size = await PaginationRequestReader.readSize(request, parameters.size, sizeBounds);
        const page = await PaginationRequestReader.readPage(request, parameters.page, size);

        return new OffsetPageRequest({ page, size, withTotal, parameters }, urlBuilder);
    }

    private resolveSizeBounds(options: Pick<KeysetPageRequestOptions, "defaultSize" | "maxSize">): SizeBounds
    {
        const defaultSize = options.defaultSize === undefined
            ? this.settings.defaultSize
            : PaginationRequestReader.requireSizeOption(options.defaultSize, "defaultSize");
        const maxSize = options.maxSize === undefined
            ? this.settings.maxSize
            : PaginationRequestReader.requireSizeOption(options.maxSize, "maxSize");

        if (defaultSize > maxSize)
        {
            if (options.defaultSize !== undefined)
            {
                throw new PaginationOptionError("defaultSize", `must not exceed maxSize — received ${defaultSize} with maxSize ${maxSize}.`);
            }

            throw new PaginationOptionError(
                "maxSize",
                `received ${maxSize}, which is below the configured default size ${defaultSize} — pass a defaultSize of at most ${maxSize} as well.`
            );
        }

        return { defaultSize, maxSize };
    }

    private static requireSizeOption(value: unknown, optionName: string): number
    {
        if (PageFieldGuards.isPositiveSafeInteger(value) === false)
        {
            throw new PaginationOptionError(optionName, `takes a positive whole number — received ${PageFieldGuards.describe(value)}.`);
        }

        return value;
    }

    /**
     * The link-window ceiling this page's `urlRange()` is judged by: the
     * setting when omitted, the number given, or `null` — the opt-out a
     * call site writes — for no ceiling. Absence is never read as "off".
     */
    private resolveMaxLinkWindow(value: unknown): number | null
    {
        if (value === undefined)
        {
            return this.settings.maxLinkWindow;
        }

        if (value === null)
        {
            return null;
        }

        if (PageFieldGuards.isPositiveSafeInteger(value) === false)
        {
            throw new PaginationOptionError(
                "maxLinkWindow",
                `takes a positive whole number, or null to lift the ceiling — received ${PageFieldGuards.describe(value)}.`
            );
        }

        return value;
    }

    private static resolveWithTotal(value: unknown): boolean
    {
        if (value === undefined)
        {
            return false;
        }

        if (typeof value !== "boolean")
        {
            throw new PaginationOptionError("withTotal", `takes true or false — received ${PageFieldGuards.describe(value)}.`);
        }

        return value;
    }

    /**
     * The names for `keys`: each override judged, each default kept,
     * and the set pairwise distinct. A collision names the key that was
     * renamed into it, so the developer is pointed at their own option.
     */
    private static resolveParameterNames<Key extends keyof PaginationParameterNames>(
        keys: readonly Key[],
        overrides: Partial<Pick<PaginationParameterNames, Key>> | undefined
    ): Pick<PaginationParameterNames, Key>
    {
        // Keyed by a generic: built up one known key at a time, so the
        // assertion only names the shape the loop below fills.
        const resolved = {} as Record<Key, string>;
        const keyByName = new Map<string, Key>();

        for (const key of keys)
        {
            const override = overrides?.[key];
            const name = override === undefined
                ? PaginationRequestReader.DEFAULT_PARAMETER_NAMES[key]
                : PaginationRequestReader.requireParameterName(override, key);
            const keyAlreadyNamed = keyByName.get(name);

            if (keyAlreadyNamed !== undefined)
            {
                const culprit = override === undefined ? keyAlreadyNamed : key;
                const other = culprit === key ? keyAlreadyNamed : key;

                throw new PaginationOptionError(
                    `parameters.${culprit}`,
                    `received '${name}', which is also the ${other} parameter — every name must be distinct.`
                );
            }

            keyByName.set(name, key);
            resolved[key] = name;
        }

        return resolved;
    }

    private static requireParameterName(value: unknown, key: string): string
    {
        if (typeof value !== "string" || value.length === 0)
        {
            throw new PaginationOptionError(`parameters.${key}`, `takes a non-empty parameter name — received ${PageFieldGuards.describe(value)}.`);
        }

        if (PaginationRequestReader.PROTOTYPE_KEYS.has(value))
        {
            throw new PaginationOptionError(`parameters.${key}`, `received '${value}' — a prototype key cannot name a parameter.`);
        }

        return value;
    }

    private static async readSize(request: HttpRequest, name: string, bounds: SizeBounds): Promise<number>
    {
        if (request.query.filled(name) === false)
        {
            return bounds.defaultSize;
        }

        return request.query.as(name, v.number().integer().between(1, bounds.maxSize));
    }

    private static async readPage(request: HttpRequest, name: string, size: number): Promise<number>
    {
        if (request.query.filled(name) === false)
        {
            return 1;
        }

        const ceiling = Math.floor(Number.MAX_SAFE_INTEGER / size);

        return request.query.as(name, v.number().integer().between(1, ceiling));
    }

    private static readCursor(request: HttpRequest, name: string): Cursor | null
    {
        if (request.query.filled(name) === false)
        {
            return null;
        }

        // `filled()` judged the first raw value non-empty; this is that
        // value, branded here and judged by the codec.
        return request.query.getAll(name)[0] as Cursor;
    }

    private static hasMethod(value: unknown, methodName: string): boolean
    {
        return typeof value === "object"
            && value !== null
            && methodName in value
            && typeof (value as Record<string, unknown>)[methodName] === "function";
    }
}
