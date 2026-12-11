import { ConfigLoader } from "#voltis/modules/Config/ConfigLoader";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import { EnvSchemaLoader } from "#voltis/modules/Config/Env/EnvSchemaLoader";
import { EnvSchemaValidator } from "#voltis/modules/Config/Env/EnvSchemaValidator";
import {
    endConfigFileLoadingPhase,
    setGlobalConfigRepository,
    setGlobalValidatedEnv,
    startConfigFileLoadingPhase,
} from "#voltis/modules/Config/GlobalConfigAccessor";

const ENV_CONFIG_NAMESPACE = "env";

export class ConfigBootstrapper
{
    private readonly envSchemaLoader: EnvSchemaLoader;
    private readonly envSchemaValidator: EnvSchemaValidator;
    private readonly configLoader: ConfigLoader;

    public constructor()
    {
        this.envSchemaLoader = new EnvSchemaLoader();
        this.envSchemaValidator = new EnvSchemaValidator();
        this.configLoader = new ConfigLoader();
    }

    public async bootstrap(basePath: string): Promise<ConfigRepository>
    {
        const validatedEnv = await this.loadAndValidateEnv(basePath);
        setGlobalValidatedEnv(validatedEnv);

        const configRepository = new ConfigRepository();
        configRepository.registerInternal(ENV_CONFIG_NAMESPACE, validatedEnv);

        await this.loadUserlandConfigFiles(basePath, configRepository);

        setGlobalConfigRepository(configRepository);

        return configRepository;
    }

    private async loadAndValidateEnv(basePath: string): Promise<Readonly<Record<string, unknown>>>
    {
        const schemaDefinition = await this.envSchemaLoader.load(basePath);

        if (schemaDefinition === null)
        {
            return Object.freeze({});
        }

        return this.envSchemaValidator.validate(schemaDefinition);
    }

    private async loadUserlandConfigFiles(basePath: string, configRepository: ConfigRepository): Promise<void>
    {
        startConfigFileLoadingPhase();

        try
        {
            await this.configLoader.loadInto(basePath, configRepository);
        }
        finally
        {
            endConfigFileLoadingPhase();
        }
    }
}
