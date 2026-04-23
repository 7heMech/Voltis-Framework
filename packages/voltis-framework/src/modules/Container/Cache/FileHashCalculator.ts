export class FileHashCalculator
{
    public calculateHash(sourceText: string): string
    {
        const hasher = new Bun.CryptoHasher("sha256");
        hasher.update(sourceText);
        return hasher.digest("hex");
    }
}
