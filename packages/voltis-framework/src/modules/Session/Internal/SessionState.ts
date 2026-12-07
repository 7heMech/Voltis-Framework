import { log } from "@voltis/modules/Logging/Helpers/log";
import { CsrfToken } from "@voltis/modules/Session/Csrf/CsrfToken";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionValueCodec } from "@voltis/modules/Session/Payload/SessionValueCodec";
import type { SessionValue } from "@voltis/modules/Session/Types/SessionValue";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * One request's view of a session's values: what was loaded, and what
 * the request has changed and removed since. Nothing here reaches the
 * store. The request's one save reads the changes from it.
 *
 * Values are held encoded, as they are stored, so a value read back in
 * the request that wrote it is what the next request will read.
 *
 * `RequestSession` is the public face of this class. The members the
 * framework alone needs, such as closing the session and reading its
 * changes, are here, so application code never sees them.
 */
export class SessionState
{
    public static readonly displayName: string = "SessionState";

    private readonly storedValues: Map<string, PlainDataValue>;

    private readonly changedKeys: Set<string> = new Set();

    private readonly removedKeys: Set<string> = new Set();

    /** Each value decoded once, until its key changes. */
    private readonly decodedValues: Map<string, SessionValue> = new Map();

    private readonly keysReportedUnreadable: Set<string> = new Set();

    private closed: boolean = false;

    private used: boolean = false;

    /**
     * `loadedValues` is the stored session's values, or `null` for a request
     * with no session. `onFirstUse` runs once, the first time application
     * code reads or writes anything of the session.
     */
    public constructor(
        loadedValues: Readonly<Record<string, PlainDataValue>> | null,
        private readonly onFirstUse: () => void
    )
    {
        this.storedValues = new Map(loadedValues === null ? [] : Object.entries(loadedValues));
    }

    /** Whether the response was finalised, after which the session cannot be used. */
    public get isClosed(): boolean
    {
        return this.closed;
    }

    /** Whether application code read or wrote anything of the session. */
    public get wasUsed(): boolean
    {
        return this.used;
    }

    public get hasChanges(): boolean
    {
        return this.changedKeys.size > 0 || this.removedKeys.size > 0;
    }

    /** Whether any value is held, the framework's own included: what decides if there is a session to store. */
    public get holdsValues(): boolean
    {
        return this.storedValues.size > 0;
    }

    public close(): void
    {
        this.closed = true;
    }

    public noteUse(): void
    {
        if (this.used)
        {
            return;
        }

        this.used = true;
        this.onFirstUse();
    }

    public has(storedKey: string): boolean
    {
        return this.storedValues.has(storedKey);
    }

    /**
     * The value under `storedKey`, or `undefined` when there is none. A
     * stored value that cannot be read back reads as absent, and is reported
     * once: stored data comes from outside the process.
     */
    public read(storedKey: string): SessionValue | undefined
    {
        if (this.storedValues.has(storedKey) === false)
        {
            return undefined;
        }

        if (this.decodedValues.has(storedKey))
        {
            return this.decodedValues.get(storedKey);
        }

        const decoding = SessionValueCodec.decode(storedKey, this.storedValues.get(storedKey));

        if (decoding.outcome === "undecodable")
        {
            this.reportUnreadable(storedKey, decoding.reason);

            return undefined;
        }

        this.decodedValues.set(storedKey, decoding.value);

        return decoding.value;
    }

    /**
     * The session's CSRF token as it is stored, or `null` when the session
     * holds none. A stored value that is not shaped like a token reads as
     * none, so the session is given a new one the next time one is asked
     * for.
     */
    public csrfToken(): string | null
    {
        const storedToken = this.read(SessionFrameworkKeys.CSRF_TOKEN);

        return CsrfToken.isWellFormed(storedToken) ? storedToken : null;
    }

    /** Stores `value` under `storedKey`, or throws `SessionValueError`. The value is no longer flashed. */
    public write(storedKey: string, value: unknown): void
    {
        this.storeEncoded(storedKey, SessionValueCodec.encode(storedKey, value));
        this.unflash(storedKey);
    }

    public remove(storedKey: string): void
    {
        this.removeStored(storedKey);
        this.unflash(storedKey);
    }

    /** Removes every value held, the framework's own included: what invalidating a session does. */
    public clear(): void
    {
        for (const storedKey of [...this.storedValues.keys()])
        {
            this.removeStored(storedKey);
        }
    }

    /**
     * Replaces the loaded values with a fresher read of the same session,
     * as taking its lock gives, keeping what this request has already
     * changed and removed on top of it.
     */
    public reload(freshValues: Readonly<Record<string, PlainDataValue>>): void
    {
        const changedValues = this.changedValues();

        this.storedValues.clear();
        this.decodedValues.clear();

        for (const [storedKey, storedValue] of Object.entries(freshValues))
        {
            if (this.removedKeys.has(storedKey) === false)
            {
                this.storedValues.set(storedKey, storedValue);
            }
        }

        for (const [storedKey, changedValue] of Object.entries(changedValues))
        {
            this.storedValues.set(storedKey, changedValue);
        }
    }

    /** Stores `value` so that it is readable on this request and the next, and then removed. */
    public flash(storedKey: string, value: unknown): void
    {
        this.write(storedKey, value);
        this.storeFlashedKeys(SessionFrameworkKeys.FLASHED_NOW, [...this.flashedKeys(SessionFrameworkKeys.FLASHED_NOW), storedKey]);
    }

    /** Keeps every value flashed by the request before for one more request. */
    public reflash(): void
    {
        this.keep(this.flashedKeys(SessionFrameworkKeys.FLASHED_BEFORE));
    }

    /** Keeps the named values, flashed by the request before, for one more request. */
    public keep(storedKeys: readonly string[]): void
    {
        const flashedBefore = this.flashedKeys(SessionFrameworkKeys.FLASHED_BEFORE);
        const keptKeys = storedKeys.filter((storedKey) => flashedBefore.includes(storedKey));

        if (keptKeys.length === 0)
        {
            return;
        }

        const flashedNow = this.flashedKeys(SessionFrameworkKeys.FLASHED_NOW);

        this.storeFlashedKeys(
            SessionFrameworkKeys.FLASHED_NOW,
            [...flashedNow, ...keptKeys.filter((storedKey) => flashedNow.includes(storedKey) === false)]
        );
        
        this.storeFlashedKeys(
            SessionFrameworkKeys.FLASHED_BEFORE,
            flashedBefore.filter((storedKey) => keptKeys.includes(storedKey) === false)
        );
    }

    /**
     * Run once as a request ends: removes what the request before flashed,
     * and marks what this request flashed to be removed when the next ends.
     */
    public ageFlashedValues(): void
    {
        for (const storedKey of this.flashedKeys(SessionFrameworkKeys.FLASHED_BEFORE))
        {
            this.removeStored(storedKey);
        }

        this.storeFlashedKeys(SessionFrameworkKeys.FLASHED_BEFORE, this.flashedKeys(SessionFrameworkKeys.FLASHED_NOW));
        this.storeFlashedKeys(SessionFrameworkKeys.FLASHED_NOW, []);
    }

    /** The keys application code stored, leaving the framework's own out. */
    public applicationKeys(): readonly string[]
    {
        return [...this.storedValues.keys()].filter((storedKey) => SessionFrameworkKeys.isFrameworkKey(storedKey) === false);
    }

    /** Every stored key with its value still encoded: what a new session's row holds. */
    public encodedValues(): Readonly<Record<string, PlainDataValue>>
    {
        return Object.fromEntries(this.storedValues);
    }

    /** The values this request stored or replaced, still encoded. */
    public changedValues(): Readonly<Record<string, PlainDataValue>>
    {
        const changed: Record<string, PlainDataValue> = {};

        for (const storedKey of this.changedKeys)
        {
            const storedValue = this.storedValues.get(storedKey);

            if (storedValue !== undefined)
            {
                changed[storedKey] = storedValue;
            }
        }

        return changed;
    }

    public removedKeyNames(): readonly string[]
    {
        return [...this.removedKeys];
    }

    /** Empties the changed and removed keys, once a save has stored them. */
    public clearTrackedChanges(): void
    {
        this.changedKeys.clear();
        this.removedKeys.clear();
    }

    private storeEncoded(storedKey: string, encodedValue: PlainDataValue): void
    {
        this.storedValues.set(storedKey, encodedValue);
        this.decodedValues.delete(storedKey);
        this.removedKeys.delete(storedKey);
        this.changedKeys.add(storedKey);
    }

    private removeStored(storedKey: string): void
    {
        if (this.storedValues.delete(storedKey) === false)
        {
            return;
        }

        this.decodedValues.delete(storedKey);
        this.changedKeys.delete(storedKey);
        this.removedKeys.add(storedKey);
    }

    private unflash(storedKey: string): void
    {
        for (const listKey of [SessionFrameworkKeys.FLASHED_NOW, SessionFrameworkKeys.FLASHED_BEFORE])
        {
            const flashedKeys = this.flashedKeys(listKey);

            if (flashedKeys.includes(storedKey))
            {
                this.storeFlashedKeys(listKey, flashedKeys.filter((flashedKey) => flashedKey !== storedKey));
            }
        }
    }

    /** A list of flashed keys as stored. Anything in it that is not a key's name is left out. */
    private flashedKeys(listKey: string): readonly string[]
    {
        const storedList = this.storedValues.get(listKey);

        return Array.isArray(storedList)
            ? storedList.filter((flashedKey): flashedKey is string => typeof flashedKey === "string")
            : [];
    }

    private storeFlashedKeys(listKey: string, flashedKeys: readonly string[]): void
    {
        if (flashedKeys.length === 0)
        {
            this.removeStored(listKey);

            return;
        }

        this.storeEncoded(listKey, [...new Set(flashedKeys)]);
    }

    private reportUnreadable(storedKey: string, reason: string): void
    {
        if (this.keysReportedUnreadable.has(storedKey))
        {
            return;
        }

        this.keysReportedUnreadable.add(storedKey);

        log().channel("Session").warn(
            "A stored session value could not be read back, so it reads as absent. " +
            "Other code wrote it, or the stored row was edited by hand.",
            { storedKey: storedKey, reason: reason }
        );
    }
}
