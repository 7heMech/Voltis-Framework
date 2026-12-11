import { mkdir, writeFile } from "node:fs/promises";
import { dirname as dirnamePath } from "node:path";

import { Command } from "#voltis/modules/Console/Command";
import { GeneratorTargetExistsError } from "#voltis/modules/Console/Errors/GeneratorTargetExistsError";
import { InvalidGeneratorNameError } from "#voltis/modules/Console/Errors/InvalidGeneratorNameError";
import { NonInteractivePromptError } from "#voltis/modules/Console/Errors/NonInteractivePromptError";
import { StubRenderer } from "#voltis/modules/Console/Generators/StubRenderer";
import { TargetPathResolver } from "#voltis/modules/Console/Generators/TargetPathResolver";
import type { Input } from "#voltis/modules/Console/Input/Input";
import type { ParsedArgumentValues } from "#voltis/modules/Console/Parsing/ParsedArgumentValues";

/**
 * Abstract base for every `create:*` scaffolding command — the
 * framework's own generators and (later) package-shipped ones sit on
 * this same class. Owns the whole generation workflow:
 *
 * 1. assert the working directory is a Voltis app root (fail loud
 *    otherwise);
 * 2. derive a PascalCase class name with the artefact's suffix from
 *    the raw name argument, and refuse any option value the stub
 *    cannot be written from — both before a module is resolved, so a
 *    bad value never waits behind the module prompt;
 * 3. resolve the target module — `--module=<Name>`, the only module
 *    when exactly one exists, or an interactive pick (`--shared`
 *    targets the shared tree for generators that support it), refuse
 *    a target the stub cannot be written for, and place the file
 *    under the generator's target directory there;
 * 4. render the stub (string-constant templates, `{{ token }}`
 *    replacement, unknown tokens throw);
 * 5. run the write steps through `io.tasks()` — an existing target
 *    without `--force` fails loud, never overwrites;
 * 6. print the created path and any next-step command hints.
 *
 * Concrete generators declare WHAT to generate (stub, suffix, target
 * directory kind, extra tokens); this base owns HOW.
 */
export abstract class Generator extends Command
{
    public static override readonly displayName: string = "Generator";

    private readonly stubRenderer = new StubRenderer();

    /** Human label for output lines — "Command", "Controller", ... */
    protected abstract artefactLabel(): string;

    /** Class-name suffix appended when absent — "Command", "Controller", ... */
    protected abstract classNameSuffix(): string;

    /**
     * The directory the artefact lands in, as segments under the module
     * root or the shared root — `["Interface", "Commands"]`,
     * `["Infrastructure", "Persistence", "Schema"]`, … — so a generator
     * can target any layer of the userland layout, not only `Interface/`.
     */
    protected abstract targetDirectory(): readonly string[];

    /**
     * The stub template constant to render. Receives the invocation's
     * parsed values so a generator whose flags select between stub
     * variants reads them as a parameter, like every other hook —
     * generators without such flags simply omit the parameter.
     */
    protected abstract stubTemplate(rawInputValues: ParsedArgumentValues): string;

    /**
     * Token map for the stub. The base supplies `className`; override
     * to add artefact-specific tokens (call `super.stubTokens(...)`
     * and spread). Receives the parsed input too, for a generator whose
     * options add tokens (`create:repository --table`).
     */
    protected stubTokens(
        className: string,
        _targetModuleName: string | null,
        _rawInputValues?: ParsedArgumentValues
    ): Readonly<Record<string, string>>
    {
        return { className: className };
    }

    /**
     * Refuses an option value the stub cannot be written from, by
     * throwing — alone, or beside the class name the name argument
     * became. Runs right after that name is derived and before a module
     * is resolved, so a generator whose options feed its stub
     * (`create:repository --table`) refuses a bad value before prompting
     * for the module. The default accepts every value.
     */
    protected assertUsableOptions(_className: string, _rawInputValues: ParsedArgumentValues): void
    {
        // Generators whose options feed no stub token have nothing to refuse.
    }

    /**
     * Refuses a target the stub cannot be written for, by throwing —
     * a file the stub imports or the next steps name, held in the
     * target's tree under another casing than the run names it, say.
     * Runs once the target module is known (`null` is the shared
     * tree), before the stub is rendered or anything is written. The
     * default accepts every target.
     */
    protected assertUsableTarget(
        _className: string,
        _targetModuleName: string | null,
        _rawInputValues: ParsedArgumentValues
    ): void
    {
        // Generators that read nothing from the target's tree have nothing to refuse.
    }

    /** Whether `--shared` may target the shared tree's equivalent of `targetDirectory()` (off by default). */
    protected supportsSharedTarget(): boolean
    {
        return false;
    }

    /**
     * Follow-up shell commands rendered via `io.commandHint()` after
     * generation. Receives the parsed input so a generator whose hints
     * vary by flag (e.g. `create:facade --request-scoped`) can branch;
     * overrides that need neither value may declare fewer parameters.
     */
    protected nextSteps(
        _className: string,
        _targetModuleName: string | null,
        _rawInputValues: ParsedArgumentValues
    ): readonly string[]
    {
        return [];
    }

    /**
     * The lead line rendered above the next steps. The default suits
     * runnable shell commands; a generator whose steps are wiring
     * INSTRUCTIONS rather than commands (create:facade's register/bind
     * steps) overrides this so the output never invites pasting an
     * instruction into a shell.
     */
    protected nextStepsLead(): string
    {
        return "Next, run:";
    }

    public async handle(input: Input): Promise<number>
    {
        const pathResolver = new TargetPathResolver(this.context.basePath);
        await pathResolver.assertVoltisAppRoot();

        const rawValues = input.raw();
        const rawName = String(rawValues.name ?? "");
        const force = rawValues.force === true;
        const useSharedTarget = this.supportsSharedTarget() && rawValues.shared === true;

        const className = this.deriveClassName(rawName);

        this.assertUsableOptions(className, rawValues);

        const targetModuleName = useSharedTarget
            ? null
            : await this.resolveTargetModule(rawValues.module, pathResolver);

        this.assertUsableTarget(className, targetModuleName, rawValues);

        const targetAbsolutePath = targetModuleName === null
            ? pathResolver.sharedPath(this.targetDirectory(), `${className}.ts`)
            : pathResolver.modulePath(targetModuleName, this.targetDirectory(), `${className}.ts`);

        // The relative path is display-only — the task title, the success
        // line and the exists error — so it is sanitised once here; the
        // absolute path does the writing.
        const targetRelativePath = this.io.sanitise(pathResolver.relativeToBase(targetAbsolutePath));
        const renderedStub = this.stubRenderer.render(
            this.stubTemplate(rawValues),
            this.stubTokens(className, targetModuleName, rawValues)
        );

        await this.io.tasks([
            {
                title: "Creating directories",
                task: async () => {
                    await mkdir(dirnamePath(targetAbsolutePath), { recursive: true });
                },
            },
            {
                title: `Writing ${targetRelativePath}`,
                task: async () => {
                    // Exclusive create ('wx') makes the filesystem itself
                    // the no-clobber authority: the exists-check and the
                    // write are one atomic step, so nothing can slip in
                    // between them. --force downgrades to a plain write.
                    try
                    {
                        await writeFile(targetAbsolutePath, renderedStub, {
                            encoding: "utf-8",
                            flag: force === true ? "w" : "wx",
                        });
                    }
                    catch (writeError)
                    {
                        if ((writeError as { code?: unknown }).code === "EEXIST")
                        {
                            throw new GeneratorTargetExistsError(targetRelativePath, { cause: writeError });
                        }

                        throw writeError;
                    }
                },
            },
        ]);

        this.io.success(`${this.artefactLabel()} created: ${targetRelativePath}`);

        const nextStepCommands = this.nextSteps(className, targetModuleName, rawValues);

        if (nextStepCommands.length > 0)
        {
            // The hints embed the module name — a directory name read from
            // disk — so each is sanitised at the echo.
            this.io.commandHint(
                nextStepCommands.map((nextStepCommand) => this.io.sanitise(nextStepCommand)),
                { lead: this.nextStepsLead() }
            );
        }

        return Command.SUCCESS;
    }

    /**
     * `"sync-calendar"` → `SyncCalendarCommand` (PascalCase words +
     * the artefact suffix, never doubled). Rejects anything that does
     * not reduce to a valid TypeScript identifier.
     */
    protected deriveClassName(rawName: string): string
    {
        return Generator.classNameFrom(rawName, this.classNameSuffix());
    }

    /**
     * The class-style name `deriveClassName()` gives `rawName` under
     * `suffix` — for naming a second artefact by another generator's
     * rule, as `--table` on `create:repository` and `create:resource`
     * names a declaration the way `create:table` does.
     */
    public static classNameFrom(rawName: string, suffix: string): string
    {
        const nameParts = rawName
            .split(/[^A-Za-z0-9]+/)
            .filter((part) => part.length > 0)
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1));

        const joinedName = nameParts.join("");

        if (/^[A-Za-z][A-Za-z0-9]*$/.test(joinedName) === false)
        {
            throw new InvalidGeneratorNameError(rawName);
        }

        // A name that reduces to the artefact suffix alone ('command',
        // 'Middleware') would generate a class named after its own kind:
        // self-extending stubs that cannot compile, or an empty CLI name
        // for commands. Naming the thing itself is the fix.
        if (joinedName === suffix)
        {
            throw new InvalidGeneratorNameError(rawName, {
                guidance:
                    `'${rawName}' names only the artefact type — nothing remains once the ` +
                    `'${suffix}' suffix is applied. Name the thing itself ` +
                    `(e.g. 'SyncOrders' becomes SyncOrders${suffix}).`,
            });
        }

        return joinedName.endsWith(suffix) ? joinedName : `${joinedName}${suffix}`;
    }

    /**
     * `rawValue` escaped for a single-quoted string literal in a stub —
     * backslashes, single quotes and line breaks — so a value read from
     * disk, such as a module directory's name, which is not guaranteed
     * to be quotable, always emits a literal that parses.
     */
    protected static escapeForSingleQuotedLiteral(rawValue: string): string
    {
        return rawValue
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "\\'")
            .replace(/\n/g, "\\n")
            .replace(/\r/g, "\\r");
    }

    /**
     * `SendEmailsCommand` → `send-emails` (suffix stripped, camel
     * boundaries kebab-cased) — the CLI-name suggestion generators
     * embed in stubs.
     */
    protected deriveKebabName(className: string): string
    {
        const suffix = this.classNameSuffix();
        const withoutSuffix = className.endsWith(suffix)
            ? className.slice(0, className.length - suffix.length)
            : className;

        return withoutSuffix
            .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
            .toLowerCase();
    }

    private async resolveTargetModule(
        moduleOptionValue: unknown,
        pathResolver: TargetPathResolver
    ): Promise<string>
    {
        const discoveredModuleNames = await pathResolver.discoverModuleNames();

        if (typeof moduleOptionValue === "string" && moduleOptionValue.length > 0)
        {
            if (discoveredModuleNames.includes(moduleOptionValue) === false)
            {
                this.fail(
                    `Module '${this.io.sanitise(moduleOptionValue)}' does not exist under modules/. ` +
                    (discoveredModuleNames.length > 0
                        ? `Available modules: ${this.io.sanitise(discoveredModuleNames.join(", "))}.`
                        : "No modules exist yet — create the module directory first.")
                );
            }

            return moduleOptionValue;
        }

        if (discoveredModuleNames.length === 0)
        {
            this.fail(
                "No modules exist under modules/ yet. Create a module directory first, " +
                "or pass --shared where supported."
            );
        }

        if (discoveredModuleNames.length === 1)
        {
            const onlyModuleName = discoveredModuleNames[0] as string;

            this.io.comment(`Targeting the only module: ${this.io.sanitise(onlyModuleName)}`);

            return onlyModuleName;
        }

        if (this.io.interactive === false)
        {
            throw new NonInteractivePromptError("--module");
        }

        // The choices are rendered, so they are sanitised for display; the
        // pick is handed back as the directory is named on disk.
        const displayNames = discoveredModuleNames.map((moduleName) => this.io.sanitise(moduleName));
        const pickedDisplayName = await this.io.suggest("Which module should this land in?", displayNames);
        const pickedIndex = displayNames.indexOf(pickedDisplayName);

        return pickedIndex === -1 ? pickedDisplayName : (discoveredModuleNames[pickedIndex] as string);
    }
}
