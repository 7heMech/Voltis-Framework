import { join as joinPath } from "node:path";

import { Command } from "@voltis/modules/Console/Command";
import { ApplicationKeyGenerator } from "@voltis/modules/Console/Env/ApplicationKeyGenerator";
import { EnvFileEditor } from "@voltis/modules/Console/Env/EnvFileEditor";
import type { Input } from "@voltis/modules/Console/Input/Input";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

/**
 * Implements `voltis key:generate` — sets APP_KEY in the project's
 * `.env`.
 *
 * Bootless by necessity, not convenience: a fresh app cannot boot
 * precisely BECAUSE its APP_KEY is missing, so this command must run
 * with no config tree and no application (the chicken-and-egg the
 * bootless tier exists for).
 *
 * Key material is printed ONLY via `--show`; the default path writes
 * the `.env` and prints just the kid — a safe, non-secret identifier.
 */
export class KeyGenerateCommand extends Command
{
    public static override readonly displayName: string = "KeyGenerateCommand";

    public static readonly signature = defineSignature("key:generate")
        .flag("show", { description: "Print the generated key instead of writing .env" })
        .flag("force", { description: "Overwrite an existing APP_KEY without confirming" });

    public static readonly description = "Set the application encryption key in .env.";

    public async handle(input: Input<typeof KeyGenerateCommand.signature>): Promise<number>
    {
        const generatedKey = ApplicationKeyGenerator.generate();

        if (input.option("show"))
        {
            this.io.line(generatedKey.raw);
            this.io.comment("Not written to .env — copy it into APP_KEY yourself.");

            return this.succeed();
        }

        const envFileEditor = await EnvFileEditor.open(joinPath(this.context.basePath, ".env"), {
            missingFileAlternative: "use --show to print a key without writing anything",
        });
        const existingKey = envFileEditor.get("APP_KEY");

        if (existingKey !== null && existingKey.length > 0 && input.option("force") === false)
        {
            if (this.io.interactive === false)
            {
                this.fail("APP_KEY is already set. Pass --force to overwrite it.");
            }

            const confirmedOverwrite = await this.io.confirm(
                "APP_KEY is already set. Overwrite it?",
                { default: false }
            );

            if (confirmedOverwrite === false)
            {
                this.io.comment("Existing key left untouched.");

                return Command.FAILURE;
            }
        }

        envFileEditor.set("APP_KEY", generatedKey.raw);
        await envFileEditor.save();

        this.io.success("Application key set successfully.");
        this.io.comment(`kid: ${generatedKey.material.kid}`);

        return this.succeed();
    }
}
