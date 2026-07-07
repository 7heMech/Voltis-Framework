import { InvalidSignatureDefinitionError } from "@voltis/modules/Console/Errors/InvalidSignatureDefinitionError";
import { GlobalOptionDefinitions } from "@voltis/modules/Console/Signature/GlobalOptionDefinitions";
import {
    ArgumentKind,
    type ArgumentDeclarationOptions,
    type ArgumentDefinition,
    type ArrayArgumentDeclarationOptions,
    type FlagDeclarationOptions,
    type OptionDeclarationOptions,
    type OptionDefinition,
} from "@voltis/modules/Console/Signature/SignatureDefinitions";

/**
 * Derives the runtime value type of one valued option from its literal
 * declaration: `{ array: true }` → `readonly string[]`; a `default` or
 * an explicit `{ optional: false }` → `string`; otherwise the option
 * may be absent → `string | undefined`.
 */
export type OptionValueFor<DeclaredOptions extends OptionDeclarationOptions> =
    DeclaredOptions extends { readonly array: true }
        ? readonly string[]
        : DeclaredOptions extends { readonly default: string }
            ? string
            : DeclaredOptions extends { readonly optional: false }
                ? string
                : string | undefined;

/**
 * The widened signature shape used where any command's signature is
 * accepted (kernel, parser, manifest) without caring about its
 * accumulated field types.
 */
export type AnyCommandSignature = CommandSignature<Record<string, unknown>, Record<string, unknown>>;

/**
 * Starts a typed signature chain for a command. See {@link CommandSignature}.
 */
export function defineSignature(commandName: string): CommandSignature<{}, {}>
{
    return new CommandSignature(commandName);
}

/**
 * The typed command-signature builder — the chained expression IS the
 * signature value assigned to `static signature`; there is no
 * `.build()` step.
 *
 * ```ts
 * public static readonly signature = defineSignature("email:send")
 *     .argument("user", { description: "The user id" })
 *     .option("queue", { shortcut: "Q" })
 *     .flag("force");
 * ```
 *
 * Each fluent call appends a runtime definition AND accumulates the
 * field's type into one of the two phantom shape parameters, so
 * `Input<typeof SendEmails.signature>` types `argument()` / `option()`
 * returns with no casts. The phantom fields are `declare`-only — they
 * never exist at runtime.
 *
 * Manifest constraint: declarations must use literal arguments only
 * (literal names, descriptions, defaults). The static manifest
 * extractor reads these chains from the AST without executing them and
 * fails loud on anything computed.
 *
 * The builder is single-use and mutates in place: every fluent call
 * appends to THIS instance and returns it re-typed, so a partially
 * built builder must never be shared across two chains — the second
 * chain would keep appending to the first's definitions while the
 * phantom types claim otherwise. Write each signature as one literal
 * chain (the manifest extractor enforces exactly that shape for
 * discovered commands).
 *
 * Global flags (`--help`, `--quiet`, `-v`, ...) never appear in the
 * accumulated shapes — they are injected into the parse separately and
 * surface on `CommandContext`, not `Input`.
 */
export class CommandSignature<
    ArgumentsShape extends Record<string, unknown> = {},
    OptionsShape extends Record<string, unknown> = {},
>
{
    public static readonly displayName: string = "CommandSignature";

    /**
     * Field names become record keys throughout the pipeline (parsed
     * values, validation input, prompt answers), so names that collide
     * with `Object.prototype` members are rejected outright — they are
     * never legitimate CLI fields and would otherwise need defensive
     * handling at every record construction downstream.
     */
    private static readonly prototypeCollidingFieldNames: ReadonlySet<string> = new Set([
        "__proto__",
        "constructor",
        "prototype",
    ]);

    /** Kebab-case: lowercase letter/digit runs separated by single dashes, starting with a letter. */
    private static readonly fieldNamePattern: RegExp = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

    /**
     * Command names are kebab-case segments joined by colons. The
     * charset is deliberately ASCII-only — names are typed at a shell,
     * matched byte-exact against the manifest, and embedded in help
     * and error output; emoji and other non-ASCII belong in
     * descriptions, never in the token itself.
     */
    private static readonly commandNamePattern: RegExp =
        /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?::[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/;

    declare public readonly argumentsShape: ArgumentsShape;
    declare public readonly optionsShape: OptionsShape;

    public readonly commandName: string;

    private readonly argumentDefinitionList: ArgumentDefinition[] = [];
    private readonly optionDefinitionList: OptionDefinition[] = [];

    public constructor(commandName: string)
    {
        if (CommandSignature.commandNamePattern.test(commandName) === false)
        {
            throw new InvalidSignatureDefinitionError(
                `Command name '${commandName}' is invalid: command names are lowercase kebab-case ` +
                `segments joined by colons, each starting with a letter ` +
                `(e.g. 'serve', 'key:generate', 'calendar:sync').`
            );
        }

        this.commandName = commandName;
    }

    public get argumentDefinitions(): readonly ArgumentDefinition[]
    {
        return this.argumentDefinitionList;
    }

    public get optionDefinitions(): readonly OptionDefinition[]
    {
        return this.optionDefinitionList;
    }

    public argument<FieldName extends string>(
        fieldName: FieldName,
        declarationOptions?: ArgumentDeclarationOptions
    ): CommandSignature<ArgumentsShape & Record<FieldName, string>, OptionsShape>
    {
        this.assertFieldNameAvailable(fieldName);
        this.assertNoArrayArgumentDeclaredYet(fieldName);

        const hasDefault = declarationOptions?.default !== undefined;
        this.assertPositionalOrderingSound(fieldName, hasDefault);

        this.argumentDefinitionList.push({
            name: fieldName,
            kind: ArgumentKind.Single,
            required: hasDefault === false,
            defaultValue: declarationOptions?.default ?? null,
            description: declarationOptions?.description ?? null,
        });

        return this as unknown as CommandSignature<ArgumentsShape & Record<FieldName, string>, OptionsShape>;
    }

    public array<FieldName extends string>(
        fieldName: FieldName,
        declarationOptions?: ArrayArgumentDeclarationOptions
    ): CommandSignature<ArgumentsShape & Record<FieldName, readonly string[]>, OptionsShape>
    {
        this.assertFieldNameAvailable(fieldName);
        this.assertNoArrayArgumentDeclaredYet(fieldName);

        const isRequired = declarationOptions?.optional !== true;
        this.assertArrayOrderingSound(fieldName, isRequired);

        this.argumentDefinitionList.push({
            name: fieldName,
            kind: ArgumentKind.Array,
            required: isRequired,
            defaultValue: null,
            description: declarationOptions?.description ?? null,
        });

        return this as unknown as CommandSignature<
            ArgumentsShape & Record<FieldName, readonly string[]>,
            OptionsShape
        >;
    }

    public flag<FieldName extends string>(
        fieldName: FieldName,
        declarationOptions?: FlagDeclarationOptions
    ): CommandSignature<ArgumentsShape, OptionsShape & Record<FieldName, boolean>>
    {
        this.assertFieldNameAvailable(fieldName);
        this.assertShortcutUsable(fieldName, declarationOptions?.shortcut);

        this.optionDefinitionList.push({
            name: fieldName,
            shortcut: declarationOptions?.shortcut ?? null,
            takesValue: false,
            array: false,
            required: false,
            defaultValue: null,
            description: declarationOptions?.description ?? null,
        });

        return this as unknown as CommandSignature<ArgumentsShape, OptionsShape & Record<FieldName, boolean>>;
    }

    public option<FieldName extends string, const DeclaredOptions extends OptionDeclarationOptions = {}>(
        fieldName: FieldName,
        declarationOptions?: DeclaredOptions
    ): CommandSignature<ArgumentsShape, OptionsShape & Record<FieldName, OptionValueFor<DeclaredOptions>>>
    {
        this.assertFieldNameAvailable(fieldName);
        this.assertShortcutUsable(fieldName, declarationOptions?.shortcut);

        const isArray = declarationOptions?.array === true;
        const hasDefault = declarationOptions?.default !== undefined;

        // A valued option is required only when explicitly declared
        // `optional: false`; an array option is required unless declared
        // `optional: true` (at least one occurrence at parse time).
        const isRequired = isArray
            ? declarationOptions?.optional !== true
            : declarationOptions?.optional === false && hasDefault === false;

        this.optionDefinitionList.push({
            name: fieldName,
            shortcut: declarationOptions?.shortcut ?? null,
            takesValue: true,
            array: isArray,
            required: isRequired,
            defaultValue: declarationOptions?.default ?? null,
            description: declarationOptions?.description ?? null,
        });

        return this as unknown as CommandSignature<
            ArgumentsShape,
            OptionsShape & Record<FieldName, OptionValueFor<DeclaredOptions>>
        >;
    }

    private assertFieldNameAvailable(fieldName: string): void
    {
        if (CommandSignature.prototypeCollidingFieldNames.has(fieldName))
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares the field '${fieldName}', which collides with a ` +
                `JavaScript object prototype member ('__proto__', 'constructor', 'prototype'). ` +
                `Prototype-colliding field names are never valid.`
            );
        }

        if (CommandSignature.fieldNamePattern.test(fieldName) === false)
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares the field '${fieldName}', which is not a valid ` +
                `field name. Field names are kebab-case: lowercase letters and digits separated by ` +
                `single dashes, starting with a letter (e.g. 'user', 'dry-run').`
            );
        }

        const collidesWithArgument = this.argumentDefinitionList.some((definition) => definition.name === fieldName);
        const collidesWithOption = this.optionDefinitionList.some((definition) => definition.name === fieldName);

        if (collidesWithArgument || collidesWithOption)
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares the field '${fieldName}' more than once. ` +
                `Argument and option names share one namespace so parsed values map to unique keys.`
            );
        }

        if (GlobalOptionDefinitions.isReservedName(fieldName))
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares '${fieldName}', which is reserved by a global flag ` +
                `(--help, --quiet, --no-interaction, --verbose, --ansi, --no-ansi, --version).`
            );
        }
    }

    private assertShortcutUsable(fieldName: string, shortcut: string | undefined): void
    {
        if (shortcut === undefined)
        {
            return;
        }

        if (shortcut.length !== 1)
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares shortcut '-${shortcut}' for '${fieldName}': ` +
                `shortcuts must be exactly one character.`
            );
        }

        if (GlobalOptionDefinitions.isReservedShortcut(shortcut))
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares shortcut '-${shortcut}' for '${fieldName}', ` +
                `which is reserved by a global flag (-h, -q, -n, -v, -V).`
            );
        }

        const collidingOption = this.optionDefinitionList.find((definition) => definition.shortcut === shortcut);

        if (collidingOption !== undefined)
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares shortcut '-${shortcut}' for both ` +
                `'${collidingOption.name}' and '${fieldName}'.`
            );
        }
    }

    private assertNoArrayArgumentDeclaredYet(fieldName: string): void
    {
        const existingArrayArgument = this.argumentDefinitionList.find(
            (definition) => definition.kind === ArgumentKind.Array
        );

        if (existingArrayArgument !== undefined)
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares '${fieldName}' after the array argument ` +
                `'${existingArrayArgument.name}'. The array argument consumes every remaining positional ` +
                `value, so it must be declared last (and at most once).`
            );
        }
    }

    /**
     * The array sibling of {@link assertPositionalOrderingSound}. The
     * remedies differ because an array argument must stay last: the
     * single-argument advice of "reorder the declarations" is
     * impossible here, so the message offers the two shapes that
     * actually work.
     */
    private assertArrayOrderingSound(fieldName: string, isRequired: boolean): void
    {
        if (isRequired === false)
        {
            return;
        }

        const precedingOptionalArgument = this.argumentDefinitionList.find(
            (definition) => definition.required === false
        );

        if (precedingOptionalArgument !== undefined)
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares the required array argument '${fieldName}' after ` +
                `the optional argument '${precedingOptionalArgument.name}'. Positional values fill in ` +
                `declaration order, so '${fieldName}' could never be supplied without ` +
                `'${precedingOptionalArgument.name}' also being given — declare the array with ` +
                `{ optional: true }, or make '${precedingOptionalArgument.name}' required.`
            );
        }
    }

    private assertPositionalOrderingSound(fieldName: string, hasDefault: boolean): void
    {
        const precedingOptionalArgument = this.argumentDefinitionList.find(
            (definition) => definition.required === false
        );

        if (precedingOptionalArgument !== undefined && hasDefault === false)
        {
            throw new InvalidSignatureDefinitionError(
                `Command '${this.commandName}' declares required argument '${fieldName}' after the ` +
                `optional argument '${precedingOptionalArgument.name}'. Positional parsing cannot tell ` +
                `which value belongs to which — give '${fieldName}' a default or reorder the declarations.`
            );
        }
    }
}
