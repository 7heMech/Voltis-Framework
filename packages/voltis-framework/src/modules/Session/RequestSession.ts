import { SessionClosedError } from "@voltis/modules/Session/Errors/SessionClosedError";
import type { FormerSessionKey } from "@voltis/modules/Session/FormerSessionKey";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import type { SessionState } from "@voltis/modules/Session/Internal/SessionState";
import type { SessionKey } from "@voltis/modules/Session/SessionKey";
import type { SessionValue } from "@voltis/modules/Session/Types/SessionValue";
import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";

/**
 * The session as one request sees it, handed out by `context.session` on
 * a route the session middleware runs on.
 *
 * Values are read and written through the typed keys a module declares
 * with `SessionSchema.define()`. Every change is held in memory, in the
 * `SessionState` this class is the public face of, and nothing here
 * reaches the store: the HTTP kernel saves the changes once, as it
 * finalises the response. A request with no stored session reads as
 * empty.
 *
 * Using any member marks the response as one no shared cache may store.
 * Once the response is finalised the session is closed, and every member
 * throws `SessionClosedError`.
 */
export class RequestSession
{
    public static readonly displayName: string = "RequestSession";

    public constructor(
        private readonly state: SessionState,
        private readonly neverFlashedInputNames: readonly string[]
    ) {}

    /**
     * The value under `key`, or `undefined` when the session holds none.
     * The value is frozen: to change it, `put()` a new one.
     */
    public get<ValueType>(key: SessionKey<ValueType> | FormerSessionKey<ValueType>): ValueType | undefined
    {
        this.use("get()");

        // The key's type is what its schema declares. A stored value is
        // judged to be plain data, never checked against that type, so a
        // value stored under another shape reads as the declared one.
        return this.state.read(key.storedKey) as ValueType | undefined;
    }

    public has(key: SessionKey<unknown> | FormerSessionKey<unknown>): boolean
    {
        this.use("has()");

        return this.state.has(key.storedKey);
    }

    /** Stores `value` under `key`, or throws `SessionValueError` when it is not plain data. */
    public put<ValueType>(key: SessionKey<ValueType>, value: ValueType): void
    {
        this.use("put()");
        this.state.write(key.storedKey, value);
    }

    public forget(key: SessionKey<unknown> | FormerSessionKey<unknown>): void
    {
        this.use("forget()");
        this.state.remove(key.storedKey);
    }

    /** Reads the value under `key` and removes it. */
    public pull<ValueType>(key: SessionKey<ValueType> | FormerSessionKey<ValueType>): ValueType | undefined
    {
        this.use("pull()");

        const value = this.state.read(key.storedKey) as ValueType | undefined;

        this.state.remove(key.storedKey);

        return value;
    }

    /**
     * Every value application code stored, under its stored key, such as
     * `cart.items`. The framework's own values are left out.
     */
    public all(): Readonly<Record<string, SessionValue>>
    {
        this.use("all()");

        const values: Record<string, SessionValue> = {};

        for (const storedKey of this.state.applicationKeys())
        {
            const value = this.state.read(storedKey);

            if (value !== undefined)
            {
                values[storedKey] = value;
            }
        }

        return Object.freeze(values);
    }

    /** Removes every value application code stored. */
    public flush(): void
    {
        this.use("flush()");

        for (const storedKey of this.state.applicationKeys())
        {
            this.state.remove(storedKey);
        }
    }

    /** Stores `value` for this request and the next one only. */
    public flash<ValueType>(key: SessionKey<ValueType>, value: ValueType): void
    {
        this.use("flash()");
        this.state.flash(key.storedKey, value);
    }

    /** Keeps every value the request before flashed for one more request. */
    public reflash(): void
    {
        this.use("reflash()");
        this.state.reflash();
    }

    /** Keeps the named values the request before flashed for one more request. */
    public keep(...keys: readonly SessionKey<unknown>[]): void
    {
        this.use("keep()");
        this.state.keep(keys.map((key) => key.storedKey));
    }

    /** Flashes validation errors for the next request, which reads them with `errors()`. */
    public flashErrors(errors: ErrorBag | Readonly<Record<string, readonly string[]>>): void
    {
        this.use("flashErrors()");
        this.state.flash(SessionFrameworkKeys.ERRORS, RequestSession.messagesOf(errors));
    }

    /** The errors the request before flashed, by field. Empty when it flashed none. */
    public errors(): Readonly<Record<string, readonly string[]>>
    {
        this.use("errors()");

        const flashedErrors = this.state.read(SessionFrameworkKeys.ERRORS);

        if (RequestSession.isPlainObject(flashedErrors) === false)
        {
            return Object.freeze({});
        }

        const messagesByField: Record<string, readonly string[]> = {};

        for (const [field, messages] of Object.entries(flashedErrors))
        {
            if (Array.isArray(messages))
            {
                messagesByField[field] = Object.freeze(messages.filter((message): message is string => typeof message === "string"));
            }
        }

        return Object.freeze(messagesByField);
    }

    /**
     * Flashes a request's input for the next request, which reads it with
     * `oldInput()`. Password fields and uploaded files are left out, at any
     * depth.
     */
    public flashInput(input: Readonly<Record<string, unknown>>): void
    {
        this.use("flashInput()");
        this.state.flash(SessionFrameworkKeys.OLD_INPUT, this.withoutUnflashableInput(input));
    }

    /** The input the request before flashed. Empty when it flashed none. */
    public oldInput(): Readonly<Record<string, SessionValue>>
    {
        this.use("oldInput()");

        const flashedInput = this.state.read(SessionFrameworkKeys.OLD_INPUT);

        // What was read is a decoded session value, so a plain object
        // among them holds session values.
        return RequestSession.isPlainObject(flashedInput)
            ? flashedInput as Readonly<Record<string, SessionValue>>
            : Object.freeze({});
    }

    /** Refuses a closed session, and notes that application code used this one. */
    private use(member: string): void
    {
        if (this.state.isClosed)
        {
            throw new SessionClosedError(member);
        }

        this.state.noteUse();
    }

    /**
     * A copy of `value` without the input names that are never flashed, and
     * without files, at any depth. Anything else is left for the session's
     * own check of what it stores.
     */
    private withoutUnflashableInput(value: unknown): unknown
    {
        if (Array.isArray(value))
        {
            return value
                .filter((element) => RequestSession.isFile(element) === false)
                .map((element) => this.withoutUnflashableInput(element));
        }

        if (RequestSession.isPlainObject(value) === false)
        {
            return value;
        }

        const flashable: Record<string, unknown> = {};

        for (const [inputName, inputValue] of Object.entries(value))
        {
            if (this.neverFlashedInputNames.includes(inputName) || RequestSession.isFile(inputValue))
            {
                continue;
            }

            flashable[inputName] = this.withoutUnflashableInput(inputValue);
        }

        return flashable;
    }

    /**
     * An error bag's messages by field. Read by its `all()` method, never
     * by its class, since a bag can come from another bundle copy.
     */
    private static messagesOf(errors: ErrorBag | Readonly<Record<string, readonly string[]>>): Record<string, readonly string[]>
    {
        const all: unknown = Reflect.get(errors, "all");
        const messagesByField: unknown = typeof all === "function" ? all.call(errors) : errors;

        return { ...(messagesByField as Record<string, readonly string[]>) };
    }

    private static isFile(value: unknown): boolean
    {
        return value instanceof Blob;
    }

    private static isPlainObject(value: unknown): value is Readonly<Record<string, unknown>>
    {
        return typeof value === "object"
            && value !== null
            && Array.isArray(value) === false
            && Object.getPrototypeOf(value) === Object.prototype;
    }
}
