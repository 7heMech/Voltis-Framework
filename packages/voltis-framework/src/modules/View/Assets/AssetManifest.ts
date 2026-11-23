import { readFileSync, statSync } from "node:fs";

import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { PrototypeSafeJson } from "@voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
import { RelativeAssetPath } from "@voltis/modules/View/Assets/RelativeAssetPath";
import { AssetEntryNotFoundError } from "@voltis/modules/View/Errors/AssetEntryNotFoundError";
import { AssetManifestInvalidError } from "@voltis/modules/View/Errors/AssetManifestInvalidError";
import { AssetManifestMissingError } from "@voltis/modules/View/Errors/AssetManifestMissingError";
import type { AssetManifestChunk } from "@voltis/modules/View/Types/AssetManifestChunk";
import type { ResolvedAssetEntry } from "@voltis/modules/View/Types/ResolvedAssetEntry";

/**
 * The manifest of the application's front-end build: which built file
 * each entry became, the stylesheets that go with it, and the chunks it
 * imports. Vite writes it with every build, and a view's `assets()`
 * reads it to name the built files in the page.
 *
 * The manifest is read from disk and is kept once read: the built files
 * and the manifest come from one build and are deployed together, so a
 * running server has no reason to read it twice. In development it is
 * read again when the file has changed, so a build made while the
 * server runs is used without a restart. A manifest that is not there
 * is not kept as an answer: it is looked for again at the next call.
 *
 * A file on disk is never trusted. Its bytes must be UTF-8, its JSON is
 * parsed with the keys that could reach an object's prototype refused,
 * every chunk is checked to its shape, and what is kept is built again
 * from the checked fields, so a key the server does not read never
 * leaves this class. Only a chunk's own fields are read: one Vite
 * leaves out reads as none, and one that is there in any other shape,
 * `null` included, is refused. A built file's path is kept only when it
 * stays inside the build folder.
 */
export class AssetManifest
{
    public static readonly displayName: string = "AssetManifest";

    private static readonly UTF8_DECODER: TextDecoder = new TextDecoder("utf-8", { fatal: true });

    /** The most entries an error lists when it names what the build does have. */
    private static readonly MOST_ENTRIES_NAMED_IN_ONE_ERROR: number = 10;

    /** The most characters of a manifest key an error shows. */
    private static readonly MOST_KEY_CHARACTERS_SHOWN: number = 120;

    private readonly manifestPath: string;
    private readonly readsAgainWhenChanged: boolean;

    // Null while no manifest has been read, or the last one looked for
    // was not there.
    private chunksByKey: ReadonlyMap<string, AssetManifestChunk> | null = null;

    // The file's size and modification time at the reading `chunksByKey`
    // came from. Kept only when the manifest is read again on a change.
    private fileStampAtReading: string | null = null;

    /**
     * `manifestPath` is the absolute path of the manifest.
     * `readsAgainWhenChanged` is on in development only: each call then
     * checks the file's size and modification time, and reads the file
     * again when either has changed.
     */
    public constructor(options: { readonly manifestPath: string; readonly readsAgainWhenChanged: boolean })
    {
        this.manifestPath = options.manifestPath;
        this.readsAgainWhenChanged = options.readsAgainWhenChanged;
    }

    /**
     * Read the manifest now, when there is one. Throws
     * `AssetManifestInvalidError` for a manifest that cannot be used,
     * and does nothing when the file is not there: an application with
     * no front-end build is not an error until a view asks for an entry.
     */
    public load(): void
    {
        this.currentChunks();
    }

    /**
     * Whether there is a manifest to read: `false` until the front end
     * has been built. Throws `AssetManifestInvalidError` for a manifest
     * that cannot be used, as `load()` does.
     */
    public isPresent(): boolean
    {
        return this.currentChunks() !== null;
    }

    /**
     * The chunk of `entry` and the chunks it imports as it loads.
     * `describedEntry` is the entry in a form that is safe to print,
     * for the error. Throws `AssetManifestMissingError` when there is
     * no manifest, and `AssetEntryNotFoundError` when the manifest has
     * no entry of that name.
     */
    public resolveEntry(entry: string, describedEntry: string): ResolvedAssetEntry
    {
        const chunksByKey = this.currentChunks();

        if (chunksByKey === null)
        {
            throw new AssetManifestMissingError(this.manifestPath);
        }

        const entryChunk = chunksByKey.get(entry);

        if (entryChunk === undefined)
        {
            throw new AssetEntryNotFoundError(
                describedEntry,
                `The build's manifest has no file of that name. ${AssetManifest.describeEntriesOf(chunksByKey)} ` +
                "An entry is named by its path from the application's root, exactly as it is written in `entries` " +
                "in vite.config.ts. After adding one there, run `bun voltis build`."
            );
        }

        if (entryChunk.isEntry === false)
        {
            throw new AssetEntryNotFoundError(
                describedEntry,
                "The build has a file of that name, but not as an entry, so a page cannot load it by name. " +
                "Add it to `entries` in vite.config.ts and run `bun voltis build`."
            );
        }

        return {
            entryChunk: entryChunk,
            importedChunks: AssetManifest.importedChunksOf(entry, entryChunk, chunksByKey),
        };
    }

    /**
     * Follow the entry's imports to the end. Each chunk is listed once,
     * however many chunks import it, and a chunk already listed is not
     * followed again, which is also what ends a circle of imports.
     */
    private static importedChunksOf(
        entryKey: string,
        entryChunk: AssetManifestChunk,
        chunksByKey: ReadonlyMap<string, AssetManifestChunk>
    ): readonly AssetManifestChunk[]
    {
        const importedChunks: AssetManifestChunk[] = [];
        const followedKeys = new Set<string>([entryKey]);

        // The keys still to follow, the next one last, so the chunks
        // come out in the order a reader of the manifest would meet
        // them: an import, then what it imports, then the next import.
        const keysToFollow: string[] = [...entryChunk.imports].reverse();

        while (keysToFollow.length > 0)
        {
            const importedKey = keysToFollow.pop() as string;
            const importedChunk = chunksByKey.get(importedKey);

            // Every import was checked to name a chunk when the manifest
            // was read, so only a key followed before is passed over.
            if (importedChunk === undefined || followedKeys.has(importedKey))
            {
                continue;
            }

            followedKeys.add(importedKey);
            importedChunks.push(importedChunk);
            keysToFollow.push(...[...importedChunk.imports].reverse());
        }

        return importedChunks;
    }

    private currentChunks(): ReadonlyMap<string, AssetManifestChunk> | null
    {
        if (this.chunksByKey !== null && this.hasFileChangedSinceReading() === false)
        {
            return this.chunksByKey;
        }

        // Stamped before the bytes are read: a build that finishes while
        // the file is being read then leaves a stamp that no longer
        // matches, and the next call reads the file again.
        const fileStamp = this.readsAgainWhenChanged ? AssetManifest.stampOf(this.manifestPath) : null;

        this.chunksByKey = this.readChunks();
        this.fileStampAtReading = fileStamp;

        return this.chunksByKey;
    }

    private hasFileChangedSinceReading(): boolean
    {
        if (this.readsAgainWhenChanged === false)
        {
            return false;
        }

        return AssetManifest.stampOf(this.manifestPath) !== this.fileStampAtReading;
    }

    /** The file's size and modification time as one value, or `null` when the file is not there. */
    private static stampOf(filePath: string): string | null
    {
        const fileStats = statSync(filePath, { throwIfNoEntry: false });

        return fileStats === undefined ? null : `${fileStats.size}:${fileStats.mtimeMs}`;
    }

    /** The manifest's chunks, or `null` when the file is not there. */
    private readChunks(): ReadonlyMap<string, AssetManifestChunk> | null
    {
        let fileBytes: Buffer;

        try
        {
            fileBytes = readFileSync(this.manifestPath);
        }
        catch (readError)
        {
            if ((readError as NodeJS.ErrnoException).code === "ENOENT")
            {
                return null;
            }

            throw this.invalid(`the file could not be read (${ThrownValueDescriber.messageOf(readError)})`, readError);
        }

        let manifestText: string;

        try
        {
            manifestText = AssetManifest.UTF8_DECODER.decode(fileBytes);
        }
        catch (decodeError)
        {
            throw this.invalid("its bytes are not UTF-8 text", decodeError);
        }

        let parsedManifest: unknown;

        try
        {
            parsedManifest = PrototypeSafeJson.parse(manifestText);
        }
        catch (parseError)
        {
            // The parser's own message can quote the file, so it travels
            // as the cause and is left out of this error's text.
            throw this.invalid("it is not JSON, or it holds a key that could reach an object's prototype", parseError);
        }

        return this.chunksFrom(parsedManifest);
    }

    /**
     * Check what the manifest holds and build the chunks again from the
     * checked fields. Throws for the first thing that is not the shape
     * of a manifest.
     */
    private chunksFrom(parsedManifest: unknown): ReadonlyMap<string, AssetManifestChunk>
    {
        if (AssetManifest.isRecord(parsedManifest) === false)
        {
            throw this.invalid("it does not hold a JSON object of chunks");
        }

        const chunksByKey = new Map<string, AssetManifestChunk>();

        for (const [chunkKey, chunkFields] of Object.entries(parsedManifest))
        {
            chunksByKey.set(chunkKey, this.chunkFrom(chunkKey, chunkFields));
        }

        for (const [chunkKey, chunk] of chunksByKey)
        {
            const unknownImport = chunk.imports.find((importedKey) => chunksByKey.has(importedKey) === false);

            if (unknownImport !== undefined)
            {
                throw this.invalid(
                    `the chunk ${AssetManifest.describeKey(chunkKey)} imports ` +
                    `${AssetManifest.describeKey(unknownImport)}, which the manifest does not hold`
                );
            }
        }

        return chunksByKey;
    }

    private chunkFrom(chunkKey: string, chunkFields: unknown): AssetManifestChunk
    {
        if (chunkKey === "" || RelativeAssetPath.holdsControlCharacter(chunkKey))
        {
            throw this.invalid("one of its chunks has a name that is empty or holds a control character");
        }

        const describedKey = AssetManifest.describeKey(chunkKey);

        if (AssetManifest.isRecord(chunkFields) === false)
        {
            throw this.invalid(`the chunk ${describedKey} is not a JSON object`);
        }

        const file = AssetManifest.ownFieldOf(chunkFields, "file", undefined);
        const stylesheets = AssetManifest.ownFieldOf(chunkFields, "css", []);
        const imports = AssetManifest.ownFieldOf(chunkFields, "imports", []);
        const isEntry = AssetManifest.ownFieldOf(chunkFields, "isEntry", false);

        if (RelativeAssetPath.isValid(file) === false)
        {
            throw this.invalid(`the chunk ${describedKey} has a 'file' that is not the path of a file in the build folder`);
        }

        if (Array.isArray(stylesheets) === false || stylesheets.every(RelativeAssetPath.isValid) === false)
        {
            throw this.invalid(
                `the chunk ${describedKey} has a 'css' that is not a list of paths of files in the build folder`
            );
        }

        if (Array.isArray(imports) === false || imports.every(AssetManifest.isChunkKey) === false)
        {
            throw this.invalid(`the chunk ${describedKey} has an 'imports' that is not a list of chunk names`);
        }

        if (typeof isEntry !== "boolean")
        {
            throw this.invalid(`the chunk ${describedKey} has an 'isEntry' that is not true or false`);
        }

        return {
            file: file,
            isEntry: isEntry,
            stylesheets: [...stylesheets],
            imports: [...imports],
        };
    }

    /**
     * The chunk's own field named `fieldName`, or `absentValue` when the
     * chunk has no such field, as Vite leaves out a field with nothing
     * in it. Only the chunk's own fields are read, so a key added to
     * `Object.prototype` elsewhere in the process is never taken for
     * one. A field that is there is returned as it is, `null` included,
     * for the checks that follow to refuse what is not its shape.
     */
    private static ownFieldOf(chunkFields: Readonly<Record<string, unknown>>, fieldName: string, absentValue: unknown): unknown
    {
        return Object.hasOwn(chunkFields, fieldName) ? chunkFields[fieldName] : absentValue;
    }

    private static isChunkKey(candidate: unknown): candidate is string
    {
        return typeof candidate === "string" && candidate !== "";
    }

    private static isRecord(candidate: unknown): candidate is Record<string, unknown>
    {
        return typeof candidate === "object" && candidate !== null && Array.isArray(candidate) === false;
    }

    /** The entries the build has, as a sentence for an error. */
    private static describeEntriesOf(chunksByKey: ReadonlyMap<string, AssetManifestChunk>): string
    {
        const entryKeys = [...chunksByKey]
            .filter(([, chunk]) => chunk.isEntry)
            .map(([chunkKey]) => chunkKey);

        if (entryKeys.length === 0)
        {
            return "The build has no entry at all.";
        }

        const namedKeys = entryKeys
            .slice(0, AssetManifest.MOST_ENTRIES_NAMED_IN_ONE_ERROR)
            .map(AssetManifest.describeKey)
            .join(", ");
        const unnamedCount = entryKeys.length - AssetManifest.MOST_ENTRIES_NAMED_IN_ONE_ERROR;

        return unnamedCount > 0
            ? `The build's entries are ${namedKeys}, and ${unnamedCount} more.`
            : `The build's entries are ${namedKeys}.`;
    }

    private static describeKey(chunkKey: string): string
    {
        return JSON.stringify(chunkKey.slice(0, AssetManifest.MOST_KEY_CHARACTERS_SHOWN));
    }

    private invalid(problem: string, cause?: unknown): AssetManifestInvalidError
    {
        return new AssetManifestInvalidError(this.manifestPath, problem, cause === undefined ? undefined : { cause: cause });
    }
}
