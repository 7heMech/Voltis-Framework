import { join as joinPath } from "node:path";

import { Command } from "@voltis/modules/Console/Command";
import { ApplicationKeyGenerator } from "@voltis/modules/Console/Env/ApplicationKeyGenerator";
import { EnvFileEditor } from "@voltis/modules/Console/Env/EnvFileEditor";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { KeyManager } from "@voltis/modules/Encryption/KeyManager";
import type { KeyMaterial } from "@voltis/modules/Encryption/Types/KeyMaterial";

/**
 * Implements `voltis key:rotate` — generates a fresh APP_KEY and
 * prepends the current one to APP_PREVIOUS_KEYS (comma-separated,
 * deduplicated by kid), writing both in one atomic `.env` save.
 *
 * Payloads encrypted under previous keys keep decrypting via kid
 * lookup; new payloads use the new key. Bootless, like key:generate —
 * rotation is an operator action on the `.env` file, not on a running
 * app.
 */
export class KeyRotateCommand extends Command
{
    public static override readonly displayName: string = "KeyRotateCommand";

    public static readonly signature = defineSignature("key:rotate")
        .flag("force", { description: "Rotate without asking for confirmation" });

    public static readonly description = "Rotate APP_KEY, moving the current key into APP_PREVIOUS_KEYS.";

    public async handle(input: Input<typeof KeyRotateCommand.signature>): Promise<number>
    {
        const envFileEditor = await EnvFileEditor.open(joinPath(this.context.basePath, ".env"));
        const currentRawKey = envFileEditor.get("APP_KEY");

        if (currentRawKey === null || currentRawKey.length === 0)
        {
            this.fail("Nothing to rotate — APP_KEY is not set. Run 'voltis key:generate' first.");
        }

        const currentMaterial = this.parseCurrentKey(currentRawKey);
        const previousMaterials = KeyManager.parsePreviousKeysList(envFileEditor.get("APP_PREVIOUS_KEYS") ?? "");

        if (input.option("force") === false)
        {
            if (this.io.interactive === false)
            {
                this.fail("Pass --force to rotate the application key non-interactively.");
            }

            const confirmedRotation = await this.io.confirm(
                "Rotate APP_KEY? The current key moves to APP_PREVIOUS_KEYS.",
                { default: false }
            );

            if (confirmedRotation === false)
            {
                this.io.comment("Keys left untouched.");

                return Command.FAILURE;
            }
        }

        const generatedKey = ApplicationKeyGenerator.generate();

        // The retiring key PREPENDS so the most recent previous key is
        // tried first at decrypt time; any older entry with the same kid
        // is dropped rather than duplicated.
        const previousRawKeys = [
            currentMaterial.raw,
            ...previousMaterials
                .filter((material) => material.kid !== currentMaterial.kid)
                .map((material) => material.raw),
        ];

        envFileEditor.set("APP_KEY", generatedKey.raw);
        envFileEditor.set("APP_PREVIOUS_KEYS", previousRawKeys.join(","));
        await envFileEditor.save();

        this.io.success("Application key rotated.");
        this.io.comment(`new key kid: ${generatedKey.material.kid}`);
        this.io.comment(`previous keys: ${previousRawKeys.length} (most recent: ${currentMaterial.kid})`);

        this.io.warn("Deploy the updated .env to EVERY instance together — a mixed fleet cannot");
        this.io.warn("read each other's fresh payloads. Data encrypted under previous keys keeps");
        this.io.warn("decrypting via kid lookup; prune APP_PREVIOUS_KEYS only after re-encrypting");
        this.io.warn("or expiring the old data.");

        return this.succeed();
    }

    private parseCurrentKey(currentRawKey: string): KeyMaterial
    {
        try
        {
            return KeyManager.parseAppKey(currentRawKey);
        }
        catch (parseError)
        {
            this.fail(
                "APP_KEY is malformed " +
                `(${parseError instanceof Error ? parseError.message : String(parseError)}) — ` +
                "fix it, or run 'voltis key:generate --force' to replace it."
            );
        }
    }
}
