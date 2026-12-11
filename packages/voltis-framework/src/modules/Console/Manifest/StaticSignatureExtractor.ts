import ts from "typescript";

import { InvalidSignatureDefinitionError } from "#voltis/modules/Console/Errors/InvalidSignatureDefinitionError";
import type { CommandManifestCommand } from "#voltis/modules/Console/Manifest/CommandManifestEntry";
import { CommandSignature, defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import type {
    ArgumentDeclarationOptions,
    ArrayArgumentDeclarationOptions,
    FlagDeclarationOptions,
    OptionDeclarationOptions,
} from "#voltis/modules/Console/Signature/SignatureDefinitions";
import type { ExtractedClassDefinition } from "#voltis/modules/Container/MapCompilation/ClassDefinitionExtractor";
import type { ParsedSourceFile } from "#voltis/modules/Container/MapCompilation/SourceFileParser";
import { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";

type ExtractedBuilderCall = {
    readonly methodName: string;
    readonly callArguments: readonly ts.Expression[];
};

type LiteralDeclarationOptions = Record<string, string | boolean>;

const allowedDeclarationKeysByMethod: Readonly<Record<string, readonly string[]>> = {
    argument: ["description", "default"],
    array: ["optional", "description"],
    flag: ["shortcut", "description"],
    option: ["shortcut", "description", "array", "optional", "default"],
};

/**
 * The console module's own AST capability: reads each exported class's
 * `static signature = defineSignature("...")....` chain — plus the
 * `description` and `promptForMissingInput` statics — WITHOUT
 * executing the file. This is what makes the command manifest possible
 * at all: listing and help never import a command file (or its
 * transitive dependency graph).
 *
 * Two hard rules, both fail-loud:
 *
 * - **Literal-only declarations.** Every argument in the chain must be
 *   a string/boolean literal or an object literal of them. Anything
 *   computed (an identifier, a template substitution, a spread, a
 *   call) throws naming the file, class, and offending call — never a
 *   silently skipped command.
 * - **Commands must be exported.** A non-exported command class would
 *   be invisible to the production class registry and fail only at
 *   dispatch in a bundle; the extractor rejects it at compile time
 *   instead.
 *
 * Extracted chains are REPLAYED through the real `defineSignature`
 * builder, so every authoring rule the builder enforces (duplicate
 * fields, array-argument ordering, shortcut collisions) applies to the
 * manifest with the same error messages as runtime.
 */
export class StaticSignatureExtractor
{
    public static readonly displayName: string = "StaticSignatureExtractor";

    public extract(
        parsedFile: ParsedSourceFile,
        classDefinitions: readonly ExtractedClassDefinition[]
    ): readonly CommandManifestCommand[]
    {
        const extractedCommands: CommandManifestCommand[] = [];

        for (const classDefinition of classDefinitions)
        {
            const signatureInitialiser = this.findStaticPropertyInitialiser(
                classDefinition.classDeclaration,
                "signature"
            );

            if (signatureInitialiser === null)
            {
                continue;
            }

            const commandSignature = this.buildSignature(
                signatureInitialiser,
                parsedFile,
                classDefinition.className
            );

            if (classDefinition.exportKind === ClassExportKind.NONE)
            {
                throw new InvalidSignatureDefinitionError(
                    `Command class '${classDefinition.className}' in '${parsedFile.relativePath}' is not exported. ` +
                    `Command classes need a statically detectable export so the production class registry can ` +
                    `reach them — add 'export' to the class (or export it via 'export { ${classDefinition.className} }').`
                );
            }

            extractedCommands.push({
                commandName: commandSignature.commandName,
                description: this.readStaticStringLiteral(
                    parsedFile,
                    classDefinition.className,
                    classDefinition.classDeclaration,
                    "description"
                ),
                classKey: `${parsedFile.relativePath}#${classDefinition.className}`,
                className: classDefinition.className,
                exportKind: classDefinition.exportKind,
                registryNamedExportIdentifier: classDefinition.registryNamedExportIdentifier,
                promptForMissingInput:
                    this.readStaticBooleanLiteral(
                        parsedFile,
                        classDefinition.className,
                        classDefinition.classDeclaration,
                        "promptForMissingInput"
                    ) ?? false,
                signature: {
                    arguments: commandSignature.argumentDefinitions,
                    options: commandSignature.optionDefinitions,
                },
            });
        }

        return extractedCommands;
    }

    private buildSignature(
        initialiser: ts.Expression,
        parsedFile: ParsedSourceFile,
        className: string
    ): CommandSignature
    {
        const builderCalls = this.unwindBuilderChain(initialiser, parsedFile, className);
        const rootCall = builderCalls[0];

        if (rootCall === undefined || rootCall.methodName !== "defineSignature")
        {
            throw this.declarationError(
                parsedFile,
                className,
                "the 'signature' static must be a defineSignature(\"...\") call chain"
            );
        }

        const commandName = this.extractStringLiteral(
            rootCall.callArguments[0],
            parsedFile,
            className,
            "defineSignature"
        );

        let commandSignature: CommandSignature = defineSignature(commandName);

        for (const builderCall of builderCalls.slice(1))
        {
            commandSignature = this.replayBuilderCall(commandSignature, builderCall, parsedFile, className);
        }

        return commandSignature;
    }

    /**
     * Unwinds `defineSignature("x").argument("a").flag("b")` into its
     * call list in declaration order. The chain shape is strict:
     * call expressions over property accesses, rooted at the
     * `defineSignature` identifier.
     */
    private unwindBuilderChain(
        expression: ts.Expression,
        parsedFile: ParsedSourceFile,
        className: string
    ): readonly ExtractedBuilderCall[]
    {
        const collectedCalls: ExtractedBuilderCall[] = [];
        let currentExpression: ts.Expression = expression;

        while (ts.isCallExpression(currentExpression))
        {
            const callee = currentExpression.expression;

            if (ts.isIdentifier(callee))
            {
                collectedCalls.unshift({
                    methodName: callee.text,
                    callArguments: currentExpression.arguments,
                });

                return collectedCalls;
            }

            if (ts.isPropertyAccessExpression(callee))
            {
                collectedCalls.unshift({
                    methodName: callee.name.text,
                    callArguments: currentExpression.arguments,
                });

                currentExpression = callee.expression;
                continue;
            }

            break;
        }

        throw this.declarationError(
            parsedFile,
            className,
            "the 'signature' static must be a plain defineSignature(\"...\") call chain with no intermediate expressions"
        );
    }

    private replayBuilderCall(
        commandSignature: CommandSignature,
        builderCall: ExtractedBuilderCall,
        parsedFile: ParsedSourceFile,
        className: string
    ): CommandSignature
    {
        const fieldName = this.extractStringLiteral(
            builderCall.callArguments[0],
            parsedFile,
            className,
            builderCall.methodName
        );

        const declarationOptions = this.extractDeclarationOptions(builderCall, parsedFile, className);

        if (builderCall.methodName === "argument")
        {
            return commandSignature.argument(fieldName, declarationOptions as ArgumentDeclarationOptions);
        }

        if (builderCall.methodName === "array")
        {
            return commandSignature.array(fieldName, declarationOptions as ArrayArgumentDeclarationOptions);
        }

        if (builderCall.methodName === "flag")
        {
            return commandSignature.flag(fieldName, declarationOptions as FlagDeclarationOptions);
        }

        if (builderCall.methodName === "option")
        {
            return commandSignature.option(fieldName, declarationOptions as OptionDeclarationOptions);
        }

        throw this.declarationError(
            parsedFile,
            className,
            `'.${builderCall.methodName}(...)' is not a signature builder method ` +
            "(expected argument, array, flag, or option)"
        );
    }

    private extractDeclarationOptions(
        builderCall: ExtractedBuilderCall,
        parsedFile: ParsedSourceFile,
        className: string
    ): LiteralDeclarationOptions | undefined
    {
        const optionsExpression = builderCall.callArguments[1];

        if (optionsExpression === undefined)
        {
            return undefined;
        }

        if (ts.isObjectLiteralExpression(optionsExpression) === false)
        {
            throw this.declarationError(
                parsedFile,
                className,
                `'.${builderCall.methodName}(...)' options must be an inline object literal`
            );
        }

        const allowedKeys = allowedDeclarationKeysByMethod[builderCall.methodName] ?? [];
        const extractedOptions: LiteralDeclarationOptions = {};

        for (const property of optionsExpression.properties)
        {
            if (ts.isPropertyAssignment(property) === false || ts.isIdentifier(property.name) === false)
            {
                throw this.declarationError(
                    parsedFile,
                    className,
                    `'.${builderCall.methodName}(...)' options must use plain literal 'key: value' properties`
                );
            }

            const propertyName = property.name.text;

            if (allowedKeys.includes(propertyName) === false)
            {
                throw this.declarationError(
                    parsedFile,
                    className,
                    `'.${builderCall.methodName}(...)' does not accept the option '${propertyName}' ` +
                    `(allowed: ${allowedKeys.join(", ")})`
                );
            }

            extractedOptions[propertyName] = this.extractLiteralValue(
                property.initializer,
                parsedFile,
                className,
                `${builderCall.methodName}.${propertyName}`
            );
        }

        return extractedOptions;
    }

    private extractLiteralValue(
        expression: ts.Expression,
        parsedFile: ParsedSourceFile,
        className: string,
        subject: string
    ): string | boolean
    {
        if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression))
        {
            return expression.text;
        }

        if (expression.kind === ts.SyntaxKind.TrueKeyword)
        {
            return true;
        }

        if (expression.kind === ts.SyntaxKind.FalseKeyword)
        {
            return false;
        }

        throw this.declarationError(
            parsedFile,
            className,
            `'${subject}' must be a string or boolean literal — computed values cannot be read statically`
        );
    }

    private extractStringLiteral(
        expression: ts.Expression | undefined,
        parsedFile: ParsedSourceFile,
        className: string,
        subject: string
    ): string
    {
        if (expression === undefined)
        {
            throw this.declarationError(parsedFile, className, `'${subject}(...)' is missing its name argument`);
        }

        const literalValue = this.extractLiteralValue(expression, parsedFile, className, subject);

        if (typeof literalValue !== "string")
        {
            throw this.declarationError(parsedFile, className, `'${subject}(...)' expects a string literal`);
        }

        return literalValue;
    }

    private findStaticPropertyInitialiser(
        classDeclaration: ts.ClassDeclaration,
        propertyName: string
    ): ts.Expression | null
    {
        for (const member of classDeclaration.members)
        {
            if (ts.isPropertyDeclaration(member) === false)
            {
                continue;
            }

            if (ts.isIdentifier(member.name) === false || member.name.text !== propertyName)
            {
                continue;
            }

            const isStatic = ts.getModifiers(member)?.some(
                (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword
            ) ?? false;

            if (isStatic === false || member.initializer === undefined)
            {
                continue;
            }

            return member.initializer;
        }

        return null;
    }

    /**
     * An absent static is a graceful default; a present-but-computed
     * one throws. Collapsing the two would let the manifest silently
     * diverge from source intent (a computed description vanishing
     * from help, a computed prompt opt-in recorded as false).
     */
    private readStaticStringLiteral(
        parsedFile: ParsedSourceFile,
        className: string,
        classDeclaration: ts.ClassDeclaration,
        propertyName: string
    ): string | null
    {
        const initialiser = this.findStaticPropertyInitialiser(classDeclaration, propertyName);

        if (initialiser === null)
        {
            return null;
        }

        if (ts.isStringLiteral(initialiser) || ts.isNoSubstitutionTemplateLiteral(initialiser))
        {
            return initialiser.text;
        }

        throw this.declarationError(
            parsedFile,
            className,
            `the '${propertyName}' static must be a literal string, or omitted`
        );
    }

    private readStaticBooleanLiteral(
        parsedFile: ParsedSourceFile,
        className: string,
        classDeclaration: ts.ClassDeclaration,
        propertyName: string
    ): boolean | null
    {
        const initialiser = this.findStaticPropertyInitialiser(classDeclaration, propertyName);

        if (initialiser === null)
        {
            return null;
        }

        if (initialiser.kind === ts.SyntaxKind.TrueKeyword)
        {
            return true;
        }

        if (initialiser.kind === ts.SyntaxKind.FalseKeyword)
        {
            return false;
        }

        throw this.declarationError(
            parsedFile,
            className,
            `the '${propertyName}' static must be the literal true or false, or omitted`
        );
    }

    private declarationError(
        parsedFile: ParsedSourceFile,
        className: string,
        detail: string
    ): InvalidSignatureDefinitionError
    {
        return new InvalidSignatureDefinitionError(
            `Cannot statically read the command signature of '${className}' in '${parsedFile.relativePath}': ${detail}. ` +
            "Signature declarations must use literal values only so the command manifest can be " +
            "built without executing the file."
        );
    }
}
