import tseslint from 'typescript-eslint';

// Base `no-restricted-syntax` selectors that apply project-wide. Pulled
// out as a shared const so file-specific override blocks can spread it
// instead of restating each entry — `no-restricted-syntax` is an
// array-valued rule, and a later override completely *replaces* the
// parent's array, so any block that wants to drop one selector must
// re-list every selector that should still apply. Centralising the
// base list here removes drift risk.
const baseRestrictedSyntax = [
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
];

// `Date` hermeticism selectors. Added on top of the base list in the
// root config; dropped in the LuxonAdapter / ValueCoercer / test
// overrides that legitimately need raw `Date` access.
const dateRestrictedSyntax = [
    {
        selector: 'NewExpression[callee.name="Date"]',
        message: 'Do not call `new Date()` directly. Use `Clock.now()` for the current instant, `Instant.fromIso(...)` for parsing, or `Instant.fromEpochMilliseconds(...)` for numeric construction. The only legitimate use of `new Date` is inside DateTime/Internal/LuxonAdapter.ts as an escape hatch.',
    },
    {
        selector: 'CallExpression[callee.object.name="Date"][callee.property.name="now"]',
        message: 'Do not call `Date.now()` directly. Use `Clock.now()` (an `Instant`) or `Clock.now().toEpochMilliseconds()` for the numeric form. The only legitimate use is inside DateTime/Internal/LuxonAdapter.ts as an escape hatch.',
    },
];

export default tseslint.config(
    {
        ignores: [
            '**/node_modules/**',
            '**/dist/**',
            '**/storage/**',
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
                    selector: ['classProperty', 'classMethod'],
                    leadingUnderscore: 'forbid',
                    trailingUnderscore: 'forbid',
                    format: null,
                },
                /**
                 * A variable named only `_` is exempt: it marks a value the code never reads,
                 * such as a loop variable, as `_` already does for an unused parameter.
                 */
                {
                    selector: 'variable',
                    leadingUnderscore: 'forbid',
                    trailingUnderscore: 'forbid',
                    format: null,
                    filter: {
                        regex: '^_$',
                        match: false,
                    },
                },
            ],

            'no-restricted-syntax': ['error', ...baseRestrictedSyntax, ...dateRestrictedSyntax],

            /**
             * Server code's output goes through the logger. A console call there is
             * allowed only where it is approved: in a file listed in an override
             * below, or with a disable comment on the call that gives the reason.
             * Browser code is exempt in its own override.
             */
            'no-console': 'error',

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

            'no-restricted-imports': [
                'error',
                {
                    paths: [
                        {
                            name: 'luxon',
                            message: 'Do not import from `luxon` directly. The DateTime module is the only place Luxon is permitted, and only via DateTime/Internal/LuxonAdapter.ts. Use voltis/datetime types in all other code.',
                        },
                    ],
                },
            ],
        },
    },
    {
        // The Config module's EnvReader is the only place legitimately allowed
        // to read raw environment variables directly. The feature-test
        // harness shares the exemption: it snapshots/restores env vars
        // around tests and builds spawn environments at the process
        // boundary — both inherently raw-env work. The example-app's
        // build scripts are the same category: they are TOOLING that
        // spawns the app, not app code running inside it, so the
        // validated-env contract they exist to exercise is not theirs
        // to consume — they must compose the child's environment raw.
        files: [
            '**/Config/Env/**/*.ts',
            '**/Testing/Internal/**/*.ts',
            '**/tests/Feature/Support/**/*.ts',
            '**/*.test.ts',
            'apps/example-app/scripts/**/*.ts',
        ],
        rules: {
            'no-restricted-properties': 'off',
        },
    },
    {
        /**
         * Tests, the test infrastructure and the example app's tooling
         * scripts write to the terminal as they need to: none of them is
         * code an application runs.
         */
        files: [
            '**/*.test.ts',
            '**/tests/**/*.ts',
            '**/Testing/Internal/**/*.ts',
            'apps/example-app/scripts/**/*.ts',
        ],
        rules: {
            'no-console': 'off',
        },
    },
    {
        /**
         * Writing to the terminal is the whole job of these files: the
         * report a failed boot prints, which may come before any logger
         * exists, the output of the command that creates a new app, and
         * the report of a release command the repository runs.
         */
        files: [
            '**/System/FatalBootErrorReporter.ts',
            'packages/create-voltis/src/ConsoleOutput.ts',
            'packages/voltis-framework/release/check-declarations.ts',
            'packages/voltis-framework/release/build-package.ts',
            'packages/voltis-framework/release/check-release.ts',
            'packages/voltis-framework/release/clean-package.ts',
            'packages/voltis-framework/release/release-status.ts',
        ],
        rules: {
            'no-console': 'off',
        },
    },
    {
        /**
         * Browser code: an application's `resources/` folders and the
         * framework's browser client. The logger is server code, so in a
         * browser the console is the log.
         */
        files: [
            '**/modules/*/resources/**/*.ts',
            '**/shared/resources/**/*.ts',
            '**/voltis-framework/src/modules/Client/**/*.ts',
        ],
        rules: {
            'no-console': 'off',
        },
    },
    {
        // DateTime/Internal/LuxonAdapter.ts is the sole canonical
        // boundary between the framework and Luxon — it owns every
        // `new Date(...)`, `Date.now()` call, and every Luxon import.
        // Nothing else in the framework is permitted to reach for
        // these APIs directly; this exception keeps the boundary
        // explicit instead of scattering eslint-disable comments
        // across the module body.
        files: [
            '**/DateTime/Internal/LuxonAdapter.ts',
        ],
        rules: {
            'no-restricted-syntax': ['error', ...baseRestrictedSyntax],
            'no-restricted-imports': 'off',
        },
    },
    {
        // Test files and internal testing helpers may construct fixtures
        // via `new Date(...)` and may import Luxon directly when the
        // test genuinely exercises adapter behaviour. The base
        // restricted-syntax rules (no default exports, no enums, no
        // shorthand methods) still apply.
        files: [
            '**/*.test.ts',
            '**/Testing/Internal/**/*.ts',
        ],
        rules: {
            'no-restricted-syntax': ['error', ...baseRestrictedSyntax],
            'no-restricted-imports': 'off',
        },
    },
    {
        // A Vite config file is read by Vite, which takes the config
        // from the file's default export and from nowhere else. It is
        // the one file in an application that Voltis does not load, so
        // the named-exports rule gives way to the tool's own contract.
        files: [
            '**/vite.config.ts',
        ],
        rules: {
            'no-restricted-syntax': [
                'error',
                ...baseRestrictedSyntax.filter((restriction) => restriction.selector !== 'ExportDefaultDeclaration'),
                ...dateRestrictedSyntax,
            ],
        },
    },
    {
        // The `resources/` folders hold an application's browser code.
        // The `Date` rules point at `Clock` and `Instant`, which are
        // server code a browser bundle cannot import, so there `Date`
        // is the only clock and the only date parser to hand. The base
        // rules still apply.
        files: [
            '**/modules/*/resources/**/*.ts',
            '**/shared/resources/**/*.ts',
        ],
        rules: {
            'no-restricted-syntax': ['error', ...baseRestrictedSyntax],
        },
    },
    {
        // ValueCoercer.toDate is the legacy data-normalisation
        // helper that predates the DateTime module. It accepts a
        // string and returns a `Date`, which is fine for userland
        // input pre-processing but bypasses Clock and Instant. A
        // dedicated toInstant variant is planned (see TODO inside
        // the file); until then the lint rule is relaxed here so
        // the existing API keeps working.
        files: [
            '**/Validation/Normalisation/ValueCoercer.ts',
        ],
        rules: {
            'no-restricted-syntax': ['error', ...baseRestrictedSyntax],
        },
    },
);
