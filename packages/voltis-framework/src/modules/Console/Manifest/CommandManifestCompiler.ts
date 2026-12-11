import { DuplicateCommandNameError } from "#voltis/modules/Console/Errors/DuplicateCommandNameError";
import { CommandManifest } from "#voltis/modules/Console/Manifest/CommandManifest";
import { CommandManifestCache } from "#voltis/modules/Console/Manifest/CommandManifestCache";
import type { CommandManifestFileEntry } from "#voltis/modules/Console/Manifest/CommandManifestEntry";
import { CommandSourceDiscoverer } from "#voltis/modules/Console/Manifest/CommandSourceDiscoverer";
import { StaticSignatureExtractor } from "#voltis/modules/Console/Manifest/StaticSignatureExtractor";
import { FileHashCalculator } from "#voltis/modules/Container/Cache/FileHashCalculator";
import { ClassDefinitionExtractor } from "#voltis/modules/Container/MapCompilation/ClassDefinitionExtractor";
import { SourceFileParser } from "#voltis/modules/Container/MapCompilation/SourceFileParser";

/**
 * Builds the command manifest for one app: discover command sources →
 * per-file SHA-256 against the cached entries (unchanged files reuse
 * their cached extraction; stale/new files re-parse; deleted files
 * drop out naturally) → duplicate-name check across the whole set →
 * cache write.
 *
 * Runs lazily on console entries only — an HTTP boot never pays for
 * this. Cost is proportional to command count, not app size, thanks to
 * the narrow `Interface/Commands/` scan roots.
 */
export class CommandManifestCompiler
{
    public static readonly displayName: string = "CommandManifestCompiler";

    private readonly sourceDiscoverer = new CommandSourceDiscoverer();
    private readonly fileHashCalculator = new FileHashCalculator();
    private readonly sourceFileParser = new SourceFileParser();
    private readonly classDefinitionExtractor = new ClassDefinitionExtractor();
    private readonly staticSignatureExtractor = new StaticSignatureExtractor();

    public async compile(basePath: string): Promise<CommandManifest>
    {
        const discoveredFiles = await this.sourceDiscoverer.discover(basePath);
        const manifestCache = new CommandManifestCache(basePath);
        const cachedManifest = await manifestCache.read();

        const cachedEntriesByPath = new Map(
            (cachedManifest?.entries ?? []).map((entry) => [entry.fileRelativePath, entry])
        );

        const freshEntries: CommandManifestFileEntry[] = [];

        for (const discoveredFile of discoveredFiles)
        {
            const sourceText = await Bun.file(discoveredFile.absolutePath).text();
            const sha256Hash = this.fileHashCalculator.calculateHash(sourceText);
            const cachedEntry = cachedEntriesByPath.get(discoveredFile.relativePath);

            if (cachedEntry !== undefined && cachedEntry.sha256Hash === sha256Hash)
            {
                freshEntries.push(cachedEntry);
                continue;
            }

            const parsedFile = this.sourceFileParser.parse(
                discoveredFile.absolutePath,
                discoveredFile.relativePath,
                sourceText
            );

            const classDefinitions = this.classDefinitionExtractor.extract(parsedFile.sourceFile);
            const commands = this.staticSignatureExtractor.extract(parsedFile, classDefinitions);

            freshEntries.push({
                fileRelativePath: discoveredFile.relativePath,
                sha256Hash: sha256Hash,
                commands: commands,
            });
        }

        this.assertNoDuplicateCommandNames(freshEntries);

        const manifestFile = await manifestCache.write(freshEntries);

        return new CommandManifest(manifestFile);
    }

    private assertNoDuplicateCommandNames(entries: readonly CommandManifestFileEntry[]): void
    {
        const sourceByCommandName = new Map<string, string>();

        for (const entry of entries)
        {
            for (const command of entry.commands)
            {
                const existingSource = sourceByCommandName.get(command.commandName);

                if (existingSource !== undefined)
                {
                    throw new DuplicateCommandNameError(
                        command.commandName,
                        existingSource,
                        `${command.className} (${entry.fileRelativePath})`
                    );
                }

                sourceByCommandName.set(
                    command.commandName,
                    `${command.className} (${entry.fileRelativePath})`
                );
            }
        }
    }
}
