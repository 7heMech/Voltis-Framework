/**
 * Runtime grammar types for command signatures.
 *
 * A `CommandSignature` accumulates these definitions as the typed
 * builder chain runs; the parser, help composer, manifest extractor,
 * and auto-prompt all read the same definitions — one schema, several
 * consumers, nothing hand-maintained twice.
 */

export type ArgumentDeclarationOptions = {
    readonly description?: string;
    readonly default?: string;
};

export type ArrayArgumentDeclarationOptions = {
    readonly optional?: boolean;
    readonly description?: string;
};

export type FlagDeclarationOptions = {
    readonly shortcut?: string;
    readonly description?: string;
};

export type OptionDeclarationOptions = {
    readonly shortcut?: string;
    readonly description?: string;
    readonly array?: boolean;
    readonly optional?: boolean;
    readonly default?: string;
};

export const ArgumentKind = {
    Single: "single",
    Array: "array",
} as const;

export type ArgumentKind = (typeof ArgumentKind)[keyof typeof ArgumentKind];

export type ArgumentDefinition = {
    readonly name: string;
    readonly kind: ArgumentKind;
    readonly required: boolean;
    readonly defaultValue: string | null;
    readonly description: string | null;
};

export type OptionDefinition = {
    readonly name: string;
    readonly shortcut: string | null;
    /** `false` marks a boolean flag; `true` marks a valued option. */
    readonly takesValue: boolean;
    readonly array: boolean;
    readonly required: boolean;
    readonly defaultValue: string | null;
    readonly description: string | null;
};

/**
 * The structural grammar surface the parser, help composer, and list
 * renderers actually read. A real `CommandSignature` satisfies it, and
 * so does a view rebuilt from the serialised command manifest — which
 * is what lets `voltis list` and `--help` render a userland command's
 * grammar without ever loading its class.
 */
export type SignatureGrammarView = {
    readonly commandName: string;
    readonly argumentDefinitions: readonly ArgumentDefinition[];
    readonly optionDefinitions: readonly OptionDefinition[];
};
