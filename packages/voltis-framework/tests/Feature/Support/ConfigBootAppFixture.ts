import { fileURLToPath } from "node:url";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Composes the two config-boot scenarios shared by the Boot suites
 * (`ApplicationConfigBoot`, `MultiBootIsolation`):
 *
 * - **base** — `minimal-app` plus an env schema, an env-driven
 *   `config/app.ts` (identity `AppBootFixture`, env-driven `environment`),
 *   a distinctive CORS origin the config assertions read back, and a
 *   `Calendar` module whose `config()` contribution the suite asserts after
 *   boot — the observable signal that userland module loading ran
 *   end-to-end, beyond the Hello module the base already carries.
 * - **runtime** — the same floor with its own identity
 *   (`AppBootRuntimeFixture`) and env schema, for the cases that prove env
 *   values flow through `config()` at boot time.
 *
 * Every composition lands on a fresh temp path, so Bun's per-absolute-path
 * module cache can never freeze one boot's `env()` results into the next —
 * the property the multi-boot isolation cases rely on.
 *
 * The remaining config-boot scenarios stay committed on purpose:
 * `application-boot-lifecycle-order` and `application-boot-register-visibility`
 * are statically imported by their suites (composition would fork the class
 * identity the assertions read static state through), and
 * `application-boot-app-missing-port` IS its deliberately-broken tree.
 */
export class ConfigBootAppFixture
{
    public static readonly displayName: string = "ConfigBootAppFixture";

    public static composeBase(): Promise<string>
    {
        return FeatureFixtureComposer.compose("minimal-app", {
            "config/app.ts": { copyFrom: ConfigBootAppFixture.overridePath("app-boot-base.ts") },
            "config/cors.ts": { copyFrom: ConfigBootAppFixture.overridePath("cors-frontend-origin.ts") },
            "env.schema.ts": { copyFrom: ConfigBootAppFixture.overridePath("env-schema-base.ts") },
            "modules/Calendar/CalendarModule.ts": {
                copyFrom: ConfigBootAppFixture.overridePath("modules/Calendar/CalendarModule.ts"),
            },
        });
    }

    public static composeRuntime(): Promise<string>
    {
        return FeatureFixtureComposer.compose("minimal-app", {
            "config/app.ts": { copyFrom: ConfigBootAppFixture.overridePath("app-boot-runtime.ts") },
            "env.schema.ts": { copyFrom: ConfigBootAppFixture.overridePath("env-schema-runtime.ts") },
        });
    }

    private static overridePath(relativePath: string): string
    {
        return fileURLToPath(
            new URL(`../fixtures/config-boot/overrides/${relativePath}`, import.meta.url)
        );
    }
}
