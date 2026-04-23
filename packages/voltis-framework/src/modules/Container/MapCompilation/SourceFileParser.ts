import ts from "typescript";

export type ParsedSourceFile = {
    readonly absolutePath: string;
    readonly relativePath: string;
    readonly sourceText: string;
    readonly sourceFile: ts.SourceFile;
};

export class SourceFileParser
{
    public parse(absolutePath: string, relativePath: string, sourceText: string): ParsedSourceFile
    {
        const sourceFile = ts.createSourceFile(
            absolutePath,
            sourceText,
            ts.ScriptTarget.ESNext,
            true,
            ts.ScriptKind.TS
        );

        return {
            absolutePath: absolutePath,
            relativePath: relativePath,
            sourceText: sourceText,
            sourceFile: sourceFile,
        };
    }
}
