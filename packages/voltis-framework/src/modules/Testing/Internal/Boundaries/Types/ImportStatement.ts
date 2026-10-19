/** One import or re-export statement in a source file, and whether the compiler erases it. */
export type ImportStatement = {
    readonly specifier: string;

    /** An `import type`, or a braced clause whose every name is marked `type`: it loads nothing at run time. */
    readonly isTypeOnly: boolean;
};
