import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { EnvReader } from "@voltis/modules/Config/Env/EnvReader";
import {
    endConfigFileLoadingPhase,
    resetGlobalConfigState,
    setGlobalConfigRepository,
    setGlobalValidatedEnv,
    startConfigFileLoadingPhase,
} from "@voltis/modules/Config/GlobalConfigAccessor";

/**
 * Install a fresh ConfigRepository (or a pre-populated one) as the current
 * global config target. Returns the repository so the test can assert against it.
 */
export function installTestConfigRepository(
    repository: ConfigRepository = new ConfigRepository()
): ConfigRepository
{
    setGlobalConfigRepository(repository);
    return repository;
}

/**
 * Install a frozen validated-env record as the one env() reads from during the
 * config-loading phase. Does not start or end the loading phase — call
 * withConfigLoadingPhase() if you need env() to actually be callable.
 */
export function installTestValidatedEnv(validatedEnv: Record<string, unknown>): void
{
    setGlobalValidatedEnv(Object.freeze({ ...validatedEnv }));
}

/**
 * Clear every piece of global config state (repository, validated env, phase flag).
 * Call this in beforeEach()/afterEach() so tests remain isolated — the Config
 * module uses module-scoped state that would otherwise leak across test files.
 */
export function clearGlobalConfigState(): void
{
    resetGlobalConfigState();
}

/**
 * Run a synchronous block with the config-loading phase flag temporarily on, so
 * env() does not throw inside the block. Useful for exercising env() behaviour
 * without constructing a full ConfigBootstrapper.
 */
export function withConfigLoadingPhase<ReturnType>(callback: () => ReturnType): ReturnType
{
    startConfigFileLoadingPhase();

    try
    {
        return callback();
    }
    finally
    {
        endConfigFileLoadingPhase();
    }
}

/**
 * An EnvReader that returns values from an in-memory map instead of Bun.env.
 * Use this when testing EnvSchemaValidator without mutating the real process
 * environment.
 */
export class StubEnvReader extends EnvReader
{
    private readonly stubValues: Readonly<Record<string, string | undefined>>;

    public constructor(stubValues: Readonly<Record<string, string | undefined>>)
    {
        super();
        this.stubValues = stubValues;
    }

    public override read(variableName: string): string | undefined
    {
        return this.stubValues[variableName];
    }
}
