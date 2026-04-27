import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";

// Module-scoped references intentionally kept private to this file. Consumers
// interact via the exported helpers so the accessor stays the single source of
// truth for the "one Application's ConfigRepository per process" invariant.
let boundRepository: ConfigRepository | null = null;
let boundValidatedEnv: Readonly<Record<string, unknown>> | null = null;
let isLoadingConfigFiles: boolean = false;

export function setGlobalConfigRepository(repository: ConfigRepository): void
{
    boundRepository = repository;
}

export function getGlobalConfigRepository(): ConfigRepository
{
    if (boundRepository === null)
    {
        throw new Error(
            "config() was called before the Config module finished bootstrapping. " +
            "Ensure the Application has started booting before reading config at runtime."
        );
    }

    return boundRepository;
}

export function setGlobalValidatedEnv(validatedEnv: Readonly<Record<string, unknown>>): void
{
    boundValidatedEnv = validatedEnv;
}

export function getGlobalValidatedEnv(): Readonly<Record<string, unknown>>
{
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
    isLoadingConfigFiles = true;
}

export function endConfigFileLoadingPhase(): void
{
    isLoadingConfigFiles = false;
}

export function isCurrentlyLoadingConfigFiles(): boolean
{
    return isLoadingConfigFiles;
}

export function resetGlobalConfigState(): void
{
    boundRepository = null;
    boundValidatedEnv = null;
    isLoadingConfigFiles = false;
}
