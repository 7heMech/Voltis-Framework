import type { LogRecord } from "@voltis/modules/Logging/LogRecord";

/** The documented exception a scan honours, where it applies. */
type RedactionScanOptions = {
    /**
     * The server's primary message, which `QueryExecutionError` embeds
     * verbatim and which, for the 22xxx family, quotes the bound value.
     * It is taken out of every message before the message is scanned.
     */
    readonly serverMessage?: string;
};

/** A planted value a scan found: the label it was planted under, and where it surfaced. */
type SentinelSighting = {
    readonly label: string;
    readonly location: string;
};

/**
 * Plants distinctive values and proves they never reach what Voltis
 * writes: an error's message and the fields it sets, and a log
 * record's message, context and extra data.
 *
 * Plant a value where data enters — a key, a cell, a parameter, a
 * property — run the code under test, then scan what it produced. A
 * scan fails naming every planted value it found and where, so one run
 * shows every leak. A planted value is a string, found when it appears
 * whole inside any string, key or symbol description the scan reaches;
 * a fragment of one is not.
 *
 * The Database module's redaction carries two documented exceptions,
 * and the scans honour both:
 * - **the server's primary message,** which `QueryExecutionError`
 *   embeds verbatim and which, for the 22xxx family, quotes the bound
 *   value: passed as `serverMessage`, it is taken out of each message
 *   before the message is scanned;
 * - **the raw driver error an error keeps as `cause`,** whose DETAIL
 *   echoes constraint values: a thrown error's `cause` is never
 *   scanned. A logged error is scanned as the log formatters write it,
 *   by name and message down its cause chain, so there the causes'
 *   messages are scanned, and the driver error's DETAIL, which no
 *   formatter writes, is not.
 */
export class RedactionSentinels
{
    private readonly labelsByPlantedValue = new Map<string, string>();

    /**
     * A distinctive string to plant, recorded so the scans look for it.
     * `label` names where it was planted, for the failure message.
     */
    public plant(label: string): string
    {
        // The closing suffix keeps one planted value from containing
        // another: `-1-q7z` is no part of `-10-q7z`.
        const plantedValue = `sentinel-${label}-${this.labelsByPlantedValue.size + 1}-q7z`;

        this.labelsByPlantedValue.set(plantedValue, label);
        return plantedValue;
    }

    /** Fails naming every planted value in `text`, read as the text found at `location`. */
    public assertAbsentFromText(text: string, location: string, options: RedactionScanOptions = {}): void
    {
        RedactionSentinels.failOn(this.sightingsInText(text, location, options));
    }

    /**
     * Fails naming every planted value in a thrown error: its name, its
     * message and each field it sets, deeply, never its `cause`.
     */
    public assertAbsentFromError(error: unknown, options: RedactionScanOptions = {}): void
    {
        RedactionSentinels.failOn(this.sightingsInThrownError(error, "error", options));
    }

    /**
     * Fails naming every planted value in log records: each one's
     * message, context and extra data, deeply, with an error in them
     * scanned as the formatters write it.
     */
    public assertAbsentFromLogRecords(records: readonly LogRecord[], options: RedactionScanOptions = {}): void
    {
        const sightings = records.flatMap((record, recordIndex) => [
            ...this.sightingsInText(record.message, `records[${recordIndex}].message`, options),
            ...this.sightingsInValue(record.context, `records[${recordIndex}].context`, options, new Set()),
            ...this.sightingsInValue(record.extra, `records[${recordIndex}].extra`, options, new Set()),
        ]);

        RedactionSentinels.failOn(sightings);
    }

    private sightingsInText(text: string, location: string, options: RedactionScanOptions): SentinelSighting[]
    {
        const scannedText = options.serverMessage === undefined || options.serverMessage.length === 0
            ? text
            : text.split(options.serverMessage).join("");

        return [...this.labelsByPlantedValue]
            .filter(([plantedValue]) => scannedText.includes(plantedValue))
            .map(([, label]) => ({ label, location }));
    }

    private sightingsInThrownError(error: unknown, location: string, options: RedactionScanOptions): SentinelSighting[]
    {
        if ((error instanceof Error) === false)
        {
            return this.sightingsInValue(error, location, options, new Set());
        }

        const fieldSightings = Object.keys(error)
            .filter((fieldName) => fieldName !== "cause")
            .flatMap((fieldName) => this.sightingsInValue(
                Reflect.get(error, fieldName),
                `${location}.${fieldName}`,
                options,
                new Set([error])
            ));

        return [
            ...this.sightingsInText(error.name, `${location}.name`, options),
            ...this.sightingsInText(error.message, `${location}.message`, options),
            ...fieldSightings,
        ];
    }

    /** A logged error, as the formatters write it: name and message, then its cause chain. */
    private sightingsInLoggedError(error: Error, location: string, options: RedactionScanOptions, seen: Set<unknown>): SentinelSighting[]
    {
        const cause: unknown = Reflect.get(error, "cause");
        const causeSightings = cause === undefined || cause === null || seen.has(cause)
            ? []
            : this.sightingsInValue(cause, `${location}.cause`, options, seen);

        return [
            ...this.sightingsInText(error.name, `${location}.name`, options),
            ...this.sightingsInText(error.message, `${location}.message`, options),
            ...causeSightings,
        ];
    }

    private sightingsInValue(value: unknown, location: string, options: RedactionScanOptions, seen: Set<unknown>): SentinelSighting[]
    {
        if (typeof value === "string")
        {
            return this.sightingsInText(value, location, options);
        }
        else if (typeof value === "symbol")
        {
            return this.sightingsInText(value.description ?? "", location, options);
        }
        else if (typeof value !== "object" || value === null || seen.has(value))
        {
            return [];
        }

        seen.add(value);

        if (value instanceof Error)
        {
            return this.sightingsInLoggedError(value, location, options, seen);
        }
        else if (value instanceof Map)
        {
            return [...value].flatMap(([entryKey, entryValue], entryIndex) => [
                ...this.sightingsInValue(entryKey, `${location}.keys[${entryIndex}]`, options, seen),
                ...this.sightingsInValue(entryValue, `${location}.values[${entryIndex}]`, options, seen),
            ]);
        }
        else if (value instanceof Set)
        {
            return [...value].flatMap((member, memberIndex) => this.sightingsInValue(member, `${location}[${memberIndex}]`, options, seen));
        }

        return Object.keys(value).flatMap((propertyName) => [
            ...this.sightingsInText(propertyName, `${location} (a key)`, options),
            ...this.sightingsInValue(Reflect.get(value, propertyName), `${location}.${propertyName}`, options, seen),
        ]);
    }

    private static failOn(sightings: readonly SentinelSighting[]): void
    {
        if (sightings.length === 0)
        {
            return;
        }

        const described = sightings.map((sighting) => `the value planted as '${sighting.label}' at ${sighting.location}`);

        throw new Error(`a planted value reached what Voltis writes: ${described.join("; ")}`);
    }
}
