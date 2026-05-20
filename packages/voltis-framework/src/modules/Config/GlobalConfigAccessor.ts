import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";

/**
 * Duplicate `@voltis/config` module instances can exist at runtime when the
 * framework is bundled but userland `config/*.ts` files are loaded via dynamic
 * `import()` from disk (those files resolve `voltis/config` against the
 * workspace/package graph rather than the inlined bundle). Module-scoped state
 * would diverge; storing globals on `globalThis` keeps a single binding across
 * every copy.
 */
const GLOBAL_ACCESSOR_SLOT_KEY = Symbol.for("voltis.framework.GlobalConfigAccessor.slot");

type GlobalAccessorSlot = {
    boundRepository: ConfigRepository | null;
    boundValidatedEnv: Readonly<Record<string, unknown>> | null;
    isLoadingConfigFiles: boolean;
};

function readSlot(): GlobalAccessorSlot
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    const existingSlot = globalRecord[GLOBAL_ACCESSOR_SLOT_KEY] as GlobalAccessorSlot | undefined;

    if (existingSlot !== undefined)
    {
        return existingSlot;
    }

    const freshSlot: GlobalAccessorSlot = {
        boundRepository: null,
        boundValidatedEnv: null,
        isLoadingConfigFiles: false,
    };

    globalRecord[GLOBAL_ACCESSOR_SLOT_KEY] = freshSlot;

    return freshSlot;
}

export function setGlobalConfigRepository(repository: ConfigRepository): void
{
    readSlot().boundRepository = repository;
}

export function getGlobalConfigRepository(): ConfigRepository
{
    const boundRepository = readSlot().boundRepository;

    if (boundRepository === null)
    {
        throw new Error(
            "config() was called before the Config module finished bootstrapping. " +
            "Ensure the Application has started booting before reading config at runtime."
        );
    }

    return boundRepository;
}

/**
 * Non-throwing variant of {@link getGlobalConfigRepository}. Returns
 * the bound repository instance, or `null` if the Config module has
 * not yet finished bootstrapping.
 *
 * Use this when a caller legitimately needs to *probe* whether config
 * is available (rather than depend on it) — typical example: a
 * framework primitive that wants to emit a "loud-by-default" behaviour
 * when called before boot, without paying for a try/catch in the hot
 * path. The public-facing surface is `config.isBound()` in the
 * `config` helper, which delegates here.
 *
 * Do **not** use this as a replacement for `getGlobalConfigRepository()`
 * at runtime — callers that genuinely depend on the config tree should
 * fail loudly via the throwing accessor.
 */
export function tryGetGlobalConfigRepository(): ConfigRepository | null
{
    return readSlot().boundRepository;
}

export function setGlobalValidatedEnv(validatedEnv: Readonly<Record<string, unknown>>): void
{
    readSlot().boundValidatedEnv = validatedEnv;
}

export function getGlobalValidatedEnv(): Readonly<Record<string, unknown>>
{
    const boundValidatedEnv = readSlot().boundValidatedEnv;

    if (boundValidatedEnv === null)
    {
        throw new Error(
            "env() was called before environment schema validation completed. " +
            "env() is only valid inside config/*.ts files during ConfigBootstrapper's load phase."
        );
    }

    return boundValidatedEnv;
}

export function startConfigFileLoadingPhase(): void
{
    readSlot().isLoadingConfigFiles = true;
}

export function endConfigFileLoadingPhase(): void
{
    readSlot().isLoadingConfigFiles = false;
}

export function isCurrentlyLoadingConfigFiles(): boolean
{
    return readSlot().isLoadingConfigFiles;
}

export function resetGlobalConfigState(): void
{
    const globalRecord = globalThis as Record<PropertyKey, unknown>;
    delete globalRecord[GLOBAL_ACCESSOR_SLOT_KEY];
}
