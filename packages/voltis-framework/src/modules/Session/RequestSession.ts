import type { Instant } from "@voltis/modules/DateTime/Instant";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { CsrfToken } from "@voltis/modules/Session/Csrf/CsrfToken";
import { CsrfTokenMask } from "@voltis/modules/Session/Csrf/CsrfTokenMask";
import { CsrfTokenNames } from "@voltis/modules/Session/Csrf/CsrfTokenNames";
import { UserAgentDescriber } from "@voltis/modules/Session/Devices/UserAgentDescriber";
import { SessionClosedError } from "@voltis/modules/Session/Errors/SessionClosedError";
import { SessionReservedKeyError } from "@voltis/modules/Session/Errors/SessionReservedKeyError";
import { SessionUserNotAttachedError } from "@voltis/modules/Session/Errors/SessionUserNotAttachedError";
import { SessionValueError } from "@voltis/modules/Session/Errors/SessionValueError";
import type { FormerSessionKey } from "@voltis/modules/Session/FormerSessionKey";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionIdentifiers } from "@voltis/modules/Session/Internal/SessionIdentifiers";
import type { SessionIdentity } from "@voltis/modules/Session/Internal/SessionIdentity";
import type { SessionState } from "@voltis/modules/Session/Internal/SessionState";
import type { SessionKey } from "@voltis/modules/Session/SessionKey";
import type { RequestSessionOptions } from "@voltis/modules/Session/Types/RequestSessionOptions";
import type { SessionDevice } from "@voltis/modules/Session/Types/SessionDevice";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
import type { SessionValue } from "@voltis/modules/Session/Types/SessionValue";
import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";

/**
 * The session as one request sees it, handed out by `context.session` on
 * a route the session middleware runs on.
 *
 * Values are read and written through the typed keys a module declares
 * with `SessionSchema.define()`. Every change is held in memory, in the
 * `SessionState` and `SessionIdentity` this class is the public face
 * of, and the HTTP kernel saves them once, as it finalises the response.
 * That includes a new ID, a user attached or detached, and an
 * invalidation: each takes effect for this request at once, and reaches
 * the store with the save. `revokeOthers()` is the one member that
 * writes to the store when it is called. A request with no stored
 * session reads as empty.
 *
 * Using any member marks the response as one no shared cache may store.
 * Once the response is finalised the session is closed, and every member
 * throws `SessionClosedError`.
 */
export class RequestSession
{
    public static readonly displayName: string = "RequestSession";

    // Every instance field and private method is ECMAScript private (`#`),
    // where the rest of the framework uses TypeScript's `private`. The
    // identity holds the loaded record, the hash of the session's ID among
    // it, and the state holds every stored value, the CSRF token among
    // them. A TypeScript `private` field is an ordinary property at
    // runtime, so logging or serialising `context.session` would print
    // them; a `#` field is never enumerated, inspected or serialised. It
    // also leaves the prototype holding only the public members, which the
    // closed-session tests read to check that every member is guarded.
    readonly #state: SessionState;

    readonly #identity: SessionIdentity;

    readonly #options: RequestSessionOptions;

    /**
     * What `flashInput()` looks for in an input's name to leave it out, in
     * lower case, since a name is matched whatever its case.
     */
    readonly #neverFlashedNameParts: readonly string[];

    /** The whole names `flashInput()` leaves out, in lower case. */
    readonly #neverFlashedNames: ReadonlySet<string>;

    /** The device is read from the user agent the first time it is asked for, and kept. */
    #deviceReading:
        | { readonly state: "not-read" }
        | { readonly state: "read"; readonly device: SessionDevice | null } = { state: "not-read" };

    public constructor(state: SessionState, identity: SessionIdentity, options: RequestSessionOptions)
    {
        this.#state = state;
        this.#identity = identity;
        this.#options = options;
        this.#neverFlashedNameParts = options.neverFlashedInputNameParts.map((namePart) => namePart.toLowerCase());
        this.#neverFlashedNames = new Set(options.neverFlashedInputNames.map((name) => name.toLowerCase()));
    }

    /**
     * The stored session's own id, a uuid that stays the same when the
     * session's ID rotates: what a list of a user's devices marks as "this
     * one". Never the ID in the visitor's cookie. `null` until the session
     * is stored, and once it is invalidated.
     */
    public get id(): string | null
    {
        this.#use("id");

        return this.#identity.id;
    }

    /** The user attached to the session, or `null` when it has none. */
    public get userId(): SessionUserId | null
    {
        this.#use("userId");

        return this.#identity.userId;
    }

    /** When the session was first stored, or `null` when it is not stored. */
    public get createdAt(): Instant | null
    {
        this.#use("createdAt");

        return this.#identity.createdAt;
    }

    /**
     * When the session's activity was last written, or `null` when it is
     * not stored. It is written at most once per
     * `session.activityRenewalInterval`, so it can trail the last request
     * by that long.
     */
    public get lastActivityAt(): Instant | null
    {
        this.#use("lastActivityAt");

        return this.#identity.lastActivityAt;
    }

    /** The session's absolute deadline, or `null` when it is not stored. */
    public get expiresAt(): Instant | null
    {
        this.#use("expiresAt");

        return this.#identity.expiresAt;
    }

    /**
     * What this request's user agent says about its device, or `null` when
     * it says nothing usable. The client's own claim, so never a security
     * signal.
     */
    public get device(): SessionDevice | null
    {
        this.#use("device");

        if (this.#deviceReading.state === "not-read")
        {
            this.#deviceReading = { state: "read", device: UserAgentDescriber.describe(this.#options.userAgent) };
        }

        return this.#deviceReading.device;
    }

    /**
     * Gives the session a new ID and keeps its values. The ID the visitor
     * held stops working once this request's session is saved. A session
     * that is not stored yet gets a fresh ID when it is, so this changes
     * nothing for one.
     */
    public regenerate(): void
    {
        this.#use("regenerate()");
        this.#identity.requestRotation();
    }

    /**
     * Discards the session: its values are removed now, and its stored row
     * is deleted when this request's session is saved. This is how a user
     * is signed out. Anything written to the session afterwards, in the
     * same request, starts a new session with no user.
     */
    public invalidate(): void
    {
        this.#use("invalidate()");
        this.#state.clear();
        this.#identity.invalidate();
    }

    /**
     * Makes `userId` the session's user, as signing in does. The session
     * keeps its values, gets a new ID and a new CSRF token, and its
     * absolute timeout starts again. A guest's session is stored by this,
     * even with no values in it. Throws `SessionUserIdError` when the id
     * does not fit `session.userIdType`.
     */
    public attachUser(userId: SessionUserId): void
    {
        this.#use("attachUser()");
        SessionIdentifiers.requireUserId(userId, this.#options.userIdType);
        this.#identity.attachUser(userId);
        this.#replaceCsrfToken();
    }

    /**
     * Removes the session's user and keeps its values, giving it a new ID
     * and a new CSRF token. To sign a user out, `invalidate()` instead:
     * this is for an app that means to keep the visitor's data. A session
     * with no user is left as it is.
     */
    public detachUser(): void
    {
        this.#use("detachUser()");

        if (this.#identity.userId === null)
        {
            return;
        }

        this.#identity.detachUser();
        this.#replaceCsrfToken();
    }

    /**
     * Deletes every other session of this session's user, now: "sign out
     * my other devices". Answers how many it deleted. Throws
     * `SessionUserNotAttachedError` when the session has no user, and
     * `SessionInTransactionError` inside a database transaction.
     */
    public async revokeOthers(): Promise<number>
    {
        this.#use("revokeOthers()");

        const userId = this.#identity.userId;

        if (userId === null)
        {
            throw new SessionUserNotAttachedError();
        }

        return await this.#options.revokeOtherSessions(userId, this.#identity.id);
    }

    /**
     * The session's CSRF token, for a form field or a header. The session
     * keeps one token, made on the first call, which stores the session,
     * and every call answers it in a new disguise, so the text differs
     * each time and each one passes `verifyCsrfToken()`. The token is
     * replaced when the session's user changes and when the session is
     * invalidated.
     *
     * `VerifyCsrfTokenMiddleware` checks it on every request that would
     * change something, on the routes it runs on.
     */
    public csrfToken(): string
    {
        this.#use("csrfToken()");

        return CsrfTokenMask.disguise(this.#state.csrfToken() ?? this.#replaceCsrfToken());
    }

    /**
     * Whether `candidate` is the session's CSRF token, in any of its
     * disguises, compared in constant time. It never makes a token.
     * Anything that is not text shaped like a disguise is refused, as is
     * every candidate while the session has no token.
     */
    public verifyCsrfToken(candidate: unknown): boolean
    {
        this.#use("verifyCsrfToken()");

        const storedToken = this.#state.csrfToken();

        if (typeof candidate !== "string" || storedToken === null)
        {
            return false;
        }

        const candidateToken = CsrfTokenMask.reveal(candidate);

        if (candidateToken === null)
        {
            return false;
        }

        // Both sides of the constant-time comparison are hashes, so they
        // are always the same length whatever was submitted.
        return Hasher.verifyToken(candidateToken, Hasher.sha512(storedToken));
    }

    /**
     * The value under `key`, or `undefined` when the session holds none.
     * The value is frozen: to change it, `put()` a new one.
     */
    public get<ValueType>(key: SessionKey<ValueType> | FormerSessionKey<ValueType>): ValueType | undefined
    {
        this.#use("get()");

        // The key's type is what its schema declares. A stored value is
        // judged to be plain data, never checked against that type, so a
        // value stored under another shape reads as the declared one.
        return this.#state.read(this.#applicationKeyOf(key)) as ValueType | undefined;
    }

    public has(key: SessionKey<unknown> | FormerSessionKey<unknown>): boolean
    {
        this.#use("has()");

        return this.#state.has(this.#applicationKeyOf(key));
    }

    /**
     * Stores `value` under `key`, or throws `SessionValueError` when it is
     * not plain data. `NoInfer` takes the value's type from the key alone,
     * so a value of a wider type, such as any string for a key typed as a
     * few string literals, does not compile.
     */
    public put<ValueType>(key: SessionKey<ValueType>, value: NoInfer<ValueType>): void
    {
        this.#use("put()");
        this.#state.write(this.#applicationKeyOf(key), value);
    }

    public forget(key: SessionKey<unknown> | FormerSessionKey<unknown>): void
    {
        this.#use("forget()");
        this.#state.remove(this.#applicationKeyOf(key));
    }

    /** Reads the value under `key` and removes it. */
    public pull<ValueType>(key: SessionKey<ValueType> | FormerSessionKey<ValueType>): ValueType | undefined
    {
        this.#use("pull()");

        const storedKey = this.#applicationKeyOf(key);
        const value = this.#state.read(storedKey) as ValueType | undefined;

        this.#state.remove(storedKey);

        return value;
    }

    /**
     * Every value application code stored, under its stored key, such as
     * `cart.items`. The framework's own values are left out.
     */
    public all(): Readonly<Record<string, SessionValue>>
    {
        this.#use("all()");

        const readableEntries: [string, SessionValue][] = [];

        for (const storedKey of this.#state.applicationKeys())
        {
            const value = this.#state.read(storedKey);

            if (value !== undefined)
            {
                readableEntries.push([storedKey, value]);
            }
        }

        // Built as data properties, never by assignment: a stored row comes
        // from outside the process, and assigning a key named `__proto__`
        // would set the result's prototype rather than store a value.
        return Object.freeze(Object.fromEntries(readableEntries));
    }

    /** Removes every value application code stored. */
    public flush(): void
    {
        this.#use("flush()");

        for (const storedKey of this.#state.applicationKeys())
        {
            this.#state.remove(storedKey);
        }
    }

    /**
     * Stores `value` for this request and the next one only. Its type is
     * taken from the key alone, as `put()`'s is.
     */
    public flash<ValueType>(key: SessionKey<ValueType>, value: NoInfer<ValueType>): void
    {
        this.#use("flash()");
        this.#state.flash(this.#applicationKeyOf(key), value);
    }

    /** Keeps every value the request before flashed for one more request. */
    public reflash(): void
    {
        this.#use("reflash()");
        this.#state.reflash();
    }

    /** Keeps the named values the request before flashed for one more request. */
    public keep(...keys: readonly SessionKey<unknown>[]): void
    {
        this.#use("keep()");
        this.#state.keep(keys.map((key) => this.#applicationKeyOf(key)));
    }

    /** Flashes validation errors for the next request, which reads them with `errors()`. */
    public flashErrors(errors: ErrorBag | Readonly<Record<string, readonly string[]>>): void
    {
        this.#use("flashErrors()");
        this.#state.flash(SessionFrameworkKeys.ERRORS, RequestSession.messagesOf(errors));
    }

    /** The errors the request before flashed, by field. Empty when it flashed none. */
    public errors(): Readonly<Record<string, readonly string[]>>
    {
        this.#use("errors()");

        const flashedErrors = this.#state.read(SessionFrameworkKeys.ERRORS);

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
     * `oldInput()`. Left out, at any depth: an input whose name contains
     * an entry of `session.input.neverFlashContaining` (by default
     * `password` and `token`) or is an entry of
     * `session.input.neverFlash`, each matched whatever the name's case;
     * the form's own `_token` field; and uploaded files. Throws
     * `SessionValueError`, naming where in the input, when what is left
     * is not plain data, such as a string holding a NUL character.
     */
    public flashInput(input: Readonly<Record<string, unknown>>): void
    {
        this.#use("flashInput()");

        try
        {
            this.#state.flash(SessionFrameworkKeys.OLD_INPUT, this.#withoutUnflashableInput(input));
        }
        catch (failure)
        {
            throw RequestSession.refusalNamingTheInput(failure);
        }
    }

    /** The input the request before flashed. Empty when it flashed none. */
    public oldInput(): Readonly<Record<string, SessionValue>>
    {
        this.#use("oldInput()");

        const flashedInput = this.#state.read(SessionFrameworkKeys.OLD_INPUT);

        // What was read is a decoded session value, so a plain object
        // among them holds session values.
        return RequestSession.isPlainObject(flashedInput)
            ? flashedInput as Readonly<Record<string, SessionValue>>
            : Object.freeze({});
    }

    /**
     * The state behind a request's session, for `FrameworkSessionValues`
     * alone: it is how another framework module keeps a value of its own
     * in the session. Everything else reaches the state through the
     * session's own members, which refuse a key of the framework's.
     */
    public static stateBehind(session: RequestSession): SessionState
    {
        return session.#state;
    }

    /** Refuses a closed session, and notes that application code used this one. */
    #use(member: string): void
    {
        if (this.#state.isClosed)
        {
            throw new SessionClosedError(member);
        }

        this.#state.noteUse();
    }

    /**
     * Gives the session a new CSRF token, in place of the one it has or
     * where it has none, and answers it.
     */
    #replaceCsrfToken(): string
    {
        const newToken = CsrfToken.generate();

        this.#state.write(SessionFrameworkKeys.CSRF_TOKEN, newToken);

        return newToken;
    }

    /**
     * The stored key of a key application code passed. One that begins
     * with `$` names a value of the framework's own, which no key made by
     * `SessionSchema.define()` can, so it is refused.
     */
    #applicationKeyOf(key: SessionKey<unknown> | FormerSessionKey<unknown>): string
    {
        if (SessionFrameworkKeys.isFrameworkKey(key.storedKey))
        {
            throw new SessionReservedKeyError(key.storedKey);
        }

        return key.storedKey;
    }

    /**
     * Whether an input of this name is left out of what `flashInput()`
     * keeps: the form's own `_token` field always, any name that is an
     * entry of `session.input.neverFlash`, and any name that contains an
     * entry of `session.input.neverFlashContaining`. Both lists are
     * matched whatever the name's case.
     */
    #isNeverFlashed(inputName: string): boolean
    {
        if (inputName === CsrfTokenNames.FORM_FIELD_NAME)
        {
            return true;
        }

        const lowerCaseName = inputName.toLowerCase();

        return this.#neverFlashedNames.has(lowerCaseName)
            || this.#neverFlashedNameParts.some((namePart) => lowerCaseName.includes(namePart));
    }

    /**
     * A copy of `value` without the input names that are never flashed, and
     * without files, at any depth. Anything else is left for the session's
     * own check of what it stores.
     */
    #withoutUnflashableInput(value: unknown): unknown
    {
        if (Array.isArray(value))
        {
            return value
                .filter((element) => RequestSession.isFile(element) === false)
                .map((element) => this.#withoutUnflashableInput(element));
        }

        if (RequestSession.isPlainObject(value) === false)
        {
            return value;
        }

        const flashable: Record<string, unknown> = {};

        for (const [inputName, inputValue] of Object.entries(value))
        {
            if (this.#isNeverFlashed(inputName) || RequestSession.isFile(inputValue))
            {
                continue;
            }

            // Defined, never assigned: an input named `__proto__` becomes a
            // key of the copy, which the session's check refuses by name,
            // rather than setting the copy's prototype.
            Object.defineProperty(flashable, inputName, {
                value: this.#withoutUnflashableInput(inputValue),
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }

        return flashable;
    }

    /**
     * A refusal of flashed input, with its path starting at `input`, the
     * argument the caller passed, rather than at the framework's own key
     * the input is stored under. Anything else is handed back as it is.
     */
    private static refusalNamingTheInput(failure: unknown): unknown
    {
        if (failure instanceof SessionValueError === false || failure.path.startsWith(SessionFrameworkKeys.OLD_INPUT) === false)
        {
            return failure;
        }

        const pathInTheInput = `input${failure.path.slice(SessionFrameworkKeys.OLD_INPUT.length)}`;

        return new SessionValueError(failure.storedKey, pathInTheInput, failure.reason, failure.description, { cause: failure });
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

    /**
     * Whether `value` is an object of plain data: one with the plain object
     * prototype, or with none, which is how a parsed request body arrives.
     */
    private static isPlainObject(value: unknown): value is Readonly<Record<string, unknown>>
    {
        if (typeof value !== "object" || value === null || Array.isArray(value))
        {
            return false;
        }

        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
