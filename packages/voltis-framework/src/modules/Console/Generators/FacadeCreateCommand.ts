import { Generator } from "@voltis/modules/Console/Generators/Generator";
import {
    facadeStub,
    facadeWithHelperStub,
    requestScopedFacadeStub,
    requestScopedFacadeWithHelperStub,
} from "@voltis/modules/Console/Generators/Stubs/facadeStub";
import type { ParsedArgumentValues } from "@voltis/modules/Console/Parsing/ParsedArgumentValues";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:facade` — scaffolds a slot-backed static facade into
 * `modules/<Module>/Interface/Facades/` (or the shared tree with
 * `--shared`). Facade names are plain (`Cart`, never `CartFacade`),
 * matching the framework's own `Hash` / `Lockbox` / `Clock`, so the
 * class-name suffix is deliberately empty. `--helper` co-exports the
 * camelCase helper twin from the same file; `--request-scoped` emits
 * the per-request family (a `RequestScopedServiceSlot` recipe facade)
 * instead of the singleton one.
 */
export class FacadeCreateCommand extends Generator
{
    public static override readonly displayName: string = "FacadeCreateCommand";

    public static readonly signature = defineSignature("create:facade")
        .argument("name", { description: "The facade name — plain, no Facade suffix (e.g. Cart)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .flag("shared", { description: "Target shared/Interface/Facades/ instead of a module" })
        .flag("helper", { description: "Also emit a camelCase helper function returning the bound service" })
        .flag("request-scoped", { description: "Emit a request-scoped facade — reads resolve through the active request scope" })
        .flag("force", { description: "Overwrite the file if it already exists" });

    public static readonly description = "Generate a slot-backed static facade class.";

    protected artefactLabel(): string
    {
        return "Facade";
    }

    protected classNameSuffix(): string
    {
        // Facades carry plain names (Cart, never CartFacade) — matching
        // Hash / Lockbox / Clock — so no suffix is ever appended.
        return "";
    }

    protected targetDirectory(): readonly string[]
    {
        return ["Interface", "Facades"];
    }

    protected stubTemplate(rawInputValues: ParsedArgumentValues): string
    {
        const wantsRequestScoped = rawInputValues["request-scoped"] === true;
        const wantsHelper = rawInputValues.helper === true;

        if (wantsRequestScoped)
        {
            return wantsHelper ? requestScopedFacadeWithHelperStub : requestScopedFacadeStub;
        }

        return wantsHelper ? facadeWithHelperStub : facadeStub;
    }

    protected override supportsSharedTarget(): boolean
    {
        return true;
    }

    protected override stubTokens(className: string, targetModuleName: string | null): Readonly<Record<string, string>>
    {
        return {
            ...super.stubTokens(className, targetModuleName),
            slotModule: this.deriveSlotModuleLiteral(targetModuleName),
            helperName: this.deriveHelperName(className),
        };
    }

    /**
     * The facade's next steps are wiring instructions, never runnable
     * shell commands — the lead must not invite pasting
     * `container.requestScoped(...)` into a terminal.
     */
    protected override nextStepsLead(): string
    {
        return "Next steps:";
    }

    protected override nextSteps(
        className: string,
        targetModuleName: string | null,
        rawInputValues: ParsedArgumentValues
    ): readonly string[]
    {
        // One location grammar for both flags: the shared tree names its
        // module file directly, so the register/boot pair reads as one
        // instruction about one file.
        const bootLocation = targetModuleName === null
            ? "shared/SharedModule.ts boot()"
            : `modules/${targetModuleName}/${targetModuleName}Module.ts boot()`;

        if (rawInputValues["request-scoped"] === true)
        {
            const registerLocation = targetModuleName === null
                ? "shared/SharedModule.ts register()"
                : `modules/${targetModuleName}/${targetModuleName}Module.ts register()`;

            return [
                `Replace the ${className}Service TODO alias with your real service import`,
                `Register it request-scoped in ${registerLocation}: container.requestScoped(${className}Service, ${className}Service)`,
                `Bind the facade in ${bootLocation}: ${className}.bind(${className}Service, container)`,
            ];
        }

        return [
            `Replace the ${className}Service TODO alias with your real service import`,
            `Bind it in ${bootLocation}: ${className}.bind(await container.resolve(...))`,
        ];
    }

    /**
     * The module value baked into the emitted `forFacade` options — the
     * module directory's name exactly as written (PascalCase by userland
     * convention), so generated files read identically to hand-written
     * ones and normalisation into the slot key happens in ONE place:
     * `forFacade`'s kebab-casing at runtime. The name is escaped for the
     * single-quoted literal because a directory name is not guaranteed
     * to be quotable. Shared facades take the literal `shared`,
     * mirroring the `shared/` tree's directory name.
     */
    private deriveSlotModuleLiteral(targetModuleName: string | null): string
    {
        if (targetModuleName === null)
        {
            return "shared";
        }

        return this.escapeForSingleQuotedLiteral(targetModuleName);
    }

    /** Escapes backslashes, single quotes, and line breaks so the emitted single-quoted literal always parses. */
    private escapeForSingleQuotedLiteral(rawValue: string): string
    {
        return rawValue
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "\\'")
            .replace(/\n/g, "\\n")
            .replace(/\r/g, "\\r");
    }

    /**
     * `CartTotals` → `cartTotals` — the camelCase helper-twin name.
     * Acronym-led names camel-case crudely (`HTTPCart` → `hTTPCart`);
     * rename in the generated file when that reads badly.
     */
    private deriveHelperName(className: string): string
    {
        return className.charAt(0).toLowerCase() + className.slice(1);
    }
}
