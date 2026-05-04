import tseslint from 'typescript-eslint';

export default tseslint.config(
    {
        ignores: [
            '**/node_modules/**',
            '**/dist/**',
            '**/*.d.ts',
        ],
    },
    {
        files: ['**/*.ts'],
        extends: [tseslint.configs.base],
        rules: {
            '@typescript-eslint/no-explicit-any': 'error',

            '@typescript-eslint/explicit-member-accessibility': ['error', {
                accessibility: 'explicit',
            }],

            '@typescript-eslint/naming-convention': [
                'error',
                // No single-letter (T, K, V) or T-prefixed (TId, TValue) generic type parameters.
                {
                    selector: 'typeParameter',
                    format: null,
                    custom: {
                        regex: '^(?![A-Z]$)(?!T[A-Z]).+',
                        match: true,
                    },
                },
                // No underscore-prefixed class members or variables — use access modifiers instead.
                {
                    selector: ['classProperty', 'classMethod', 'variable'],
                    leadingUnderscore: 'forbid',
                    trailingUnderscore: 'forbid',
                    format: null,
                },
            ],

            'no-restricted-syntax': [
                'error',
                {
                    selector: 'ExportDefaultDeclaration',
                    message: 'Use named exports only. export default is not allowed in Voltis.',
                },
                {
                    selector: 'TSEnumDeclaration',
                    message: 'TypeScript enums are not allowed. Use an "as const" object with a derived union type instead.',
                },
                {
                    selector: 'Property[method=true]',
                    message: 'Shorthand method syntax is not allowed in object literals. Use the explicit "key: function()" form instead.',
                },
            ],

            'no-restricted-properties': [
                'error',
                {
                    object: 'process',
                    property: 'env',
                    message: 'Do not access process.env directly. Use the config() helper or the env() helper inside config files.',
                },
                {
                    object: 'Bun',
                    property: 'env',
                    message: 'Do not access Bun.env directly. Use the config() helper or the env() helper inside config files.',
                },
            ],
        },
    },
    {
        // The Config module's EnvReader is the only place legitimately allowed
        // to read raw environment variables directly.
        files: [
            '**/Config/Env/**/*.ts',
            '**/Testing/Internal/**/*.ts',
            '**/*.test.ts',
        ],
        rules: {
            'no-restricted-properties': 'off',
        },
    },
);
