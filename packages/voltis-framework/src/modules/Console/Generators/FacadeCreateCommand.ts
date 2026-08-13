import { kebabCaseSlotSegment } from "@voltis/modules/Container/GlobalSlots/Helpers/kebabCaseSlotSegment";
import { Generator } from "@voltis/modules/Console/Generators/Generator";
import { facadeStub, facadeWithHelperStub } from "@voltis/modules/Console/Generators/Stubs/facadeStub";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * `voltis create:facade` — scaffolds a slot-backed static facade into
 * `modules/<Module>/Interface/Facades/` (or the shared tree with
 * `--shared`). Facade names are plain (`Cart`, never `CartFacade`),
 * matching the framework's own `Hash` / `Lockbox` / `Clock`, so the
 * class-name suffix is deliberately empty. `--helper` co-exports the
 * camelCase helper twin from the same file.
 */
export class FacadeCreateCommand extends Generator
{
    public static override readonly displayName: string = "FacadeCreateCommand";

    public static readonly signature = defineSignature("create:facade")
        .argument("name", { description: "The facade name — plain, no Facade suffix (e.g. Cart)" })
        .option("module", { shortcut: "m", description: "Target module (prompted when omitted)" })
        .flag("shared", { description: "Target shared/Interface/Facades/ instead of a module" })
        .flag("helper", { description: "Also emit a camelCase helper function returning the bound service" })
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

    protected interfaceKind(): string
    {
        return "Facades";
    }

    protected stubTemplate(): string
    {
        return this.wantsHelper() ? facadeWithHelperStub : facadeStub;
    }

    protected override supportsSharedTarget(): boolean
    {
        return true;
    }

    protected override stubTokens(className: string, targetModuleName: string | null): Readonly<Record<string, string>>
    {
        return {
            ...super.stubTokens(className, targetModuleName),
            slotModule: this.deriveSlotModuleSegment(targetModuleName),
            helperName: this.deriveHelperName(className),
        };
    }

    protected override nextSteps(className: string, targetModuleName: string | null): readonly string[]
    {
        const bootLocation = targetModuleName === null
            ? "a module's boot() (e.g. shared/SharedModule.ts)"
            : `modules/${targetModuleName}/${targetModuleName}Module.ts boot()`;

        return [
            `Replace the ${className}Service TODO alias with your real service import`,
            `Bind it in ${bootLocation}: ${className}.bind(await container.resolve(...))`,
        ];
    }

    /**
     * The module segment baked into the emitted `forFacade` options —
     * kebab-cased at generation time with the SAME algorithm `forFacade`
     * applies at runtime (`kebabCaseSlotSegment`), so the pre-pass is
     * genuinely idempotent and generated output derives the same slot
     * key as the same names hand-written. The pre-pass exists so the
     * emitted literal is always quotable (a directory name is not
     * guaranteed to be a clean identifier). Shared facades take the
     * literal `shared` segment.
     */
    private deriveSlotModuleSegment(targetModuleName: string | null): string
    {
        if (targetModuleName === null)
        {
            return "shared";
        }

        return kebabCaseSlotSegment(targetModuleName);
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

    private wantsHelper(): boolean
    {
        return this.rawInputValues.helper === true;
    }
}
