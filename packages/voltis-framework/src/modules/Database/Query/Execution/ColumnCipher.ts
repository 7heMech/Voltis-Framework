import { ColumnDecryptionError } from "#voltis/modules/Database/Errors/ColumnDecryptionError";
import { EncryptedPlaintextKind } from "#voltis/modules/Database/Types/ColumnEncryption";
import { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import type { BoundLockbox } from "#voltis/modules/Encryption/BoundLockbox";
import type { ColumnEncryption } from "#voltis/modules/Database/Types/ColumnEncryption";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

/**
 * The two crossings of an encrypted column's value — and only that
 * value. OUT: the binds the grammar marked as an encrypted column's
 * plaintext become tokens at the execution boundary (`QueryTarget`
 * and the stream leases), so a statement is inspectable as written
 * (`toSql()` shows the plaintext bind) and never sent as written; a
 * statement without a marked bind passes through as the same object.
 * IN: one cell at a time for the `RowAssembler`, which decrypts every
 * projected cell whose entry carries cipher facts as it builds rows —
 * a JSON plaintext parsed prototype-safe with the dangerous keys
 * stripped, as the module's JSON column parsers do. Nothing is
 * resolved or awaited on the lockbox until a marked bind or an
 * encrypted cell is actually met.
 *
 * Lockboxes are resolved per purpose on first use and memoised; the
 * `EncryptionManager` comes through the container, as the cursor
 * codec's does, so production never misses it and a hand-wired
 * container without Encryption fails loud at the first encrypted
 * value rather than at boot.
 */
export class ColumnCipher
{
    private readonly lockboxes = new Map<string, Promise<BoundLockbox>>();
    private managerPromise: Promise<EncryptionManager> | null = null;

    public constructor(private readonly container: ServiceContainer) {}

    /**
     * Encrypts ONLY the binds the grammar marked as an encrypted column's
     * plaintext — the text and every other bind are untouched, and a
     * statement with no marks comes back as the same object, with no
     * lockbox resolved. What comes back is what the driver receives.
     */
    public async encryptMarkedBinds(statement: CompiledStatement): Promise<CompiledStatement>
    {
        const marks = statement.encryptedParameters;

        if (marks === undefined || marks.length === 0)
        {
            return statement;
        }

        const parameters = [...statement.parameters];

        for (const mark of marks)
        {
            if (mark.index < 1 || mark.index > parameters.length)
            {
                throw new QueryBuildError(`the statement marks parameter ${mark.index} as encrypted, but binds ${parameters.length} — the marks and the parameters disagree`);
            }

            parameters[mark.index - 1] = await this.encryptValue(parameters[mark.index - 1], mark.encryption);
        }

        // The marks are consumed: the positions they named now hold
        // tokens, and a second pass must never encrypt those again.
        return {
            text: statement.text,
            parameters,
            ...(statement.dirtiesSessionState === undefined ? {} : { dirtiesSessionState: statement.dirtiesSessionState }),
            ...(statement.declaredLock === undefined ? {} : { declaredLock: statement.declaredLock }),
        };
    }

    /** One cell under its column's cipher facts; `null` stays `null`. Names the column path on failure, never the cell. */
    public async decryptCell(cell: DatabaseValue, encryption: ColumnEncryption, columnPath: string): Promise<DatabaseValue>
    {
        if (cell === null)
        {
            return null;
        }

        // A token is text; anything else in the cell was never written
        // through this column's cipher.
        if (typeof cell !== "string")
        {
            throw new ColumnDecryptionError(columnPath);
        }

        const lockbox = await this.lockboxFor(encryption.purpose);
        const decrypted = await lockbox.tryDecrypt(cell);

        if (decrypted.ok === false)
        {
            throw new ColumnDecryptionError(columnPath, { cause: decrypted.error });
        }

        if (encryption.plaintextKind === EncryptedPlaintextKind.Text)
        {
            return decrypted.value;
        }

        try
        {
            return PrototypeSafeJson.parse<DatabaseValue>(decrypted.value, { dangerousKeys: "strip" });
        }
        catch (parseFailure)
        {
            throw new ColumnDecryptionError(columnPath, { cause: parseFailure });
        }
    }

    private async encryptValue(plaintext: DatabaseValue, encryption: ColumnEncryption): Promise<DatabaseValue>
    {
        if (plaintext === null)
        {
            return null;
        }

        const lockbox = await this.lockboxFor(encryption.purpose);

        if (encryption.plaintextKind === EncryptedPlaintextKind.Text)
        {
            if (typeof plaintext !== "string")
            {
                throw new QueryBuildError(`an encrypted text column binds a string — received ${typeof plaintext}`);
            }

            return await lockbox.encrypt(plaintext);
        }

        return await lockbox.encrypt(JSON.stringify(plaintext));
    }

    private async lockboxFor(purpose: string): Promise<BoundLockbox>
    {
        const memoised = this.lockboxes.get(purpose);

        if (memoised !== undefined)
        {
            return await memoised;
        }

        const resolving = this.resolveManager().then((manager) => manager.forPurpose(purpose));

        this.lockboxes.set(purpose, resolving);

        try
        {
            return await resolving;
        }
        catch (resolutionFailure)
        {
            // Not memoised on failure, so a container that gains
            // Encryption later is not stuck on the first miss.
            this.lockboxes.delete(purpose);
            throw resolutionFailure;
        }
    }

    private resolveManager(): Promise<EncryptionManager>
    {
        if (this.managerPromise === null)
        {
            this.managerPromise = this.container.resolve(EncryptionManager).catch((resolutionFailure: unknown) =>
            {
                this.managerPromise = null;
                throw resolutionFailure;
            });
        }

        return this.managerPromise;
    }
}
