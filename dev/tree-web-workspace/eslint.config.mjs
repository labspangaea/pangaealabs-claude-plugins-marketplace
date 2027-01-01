// @ts-check
// tree-web's lint (scripts/lint.ts runs it, from the repo root). `error` is a gate (lint.ts fails);
// `warn` is a report (printed, never fails).
import tseslint from 'typescript-eslint';
import sonarjs from 'eslint-plugin-sonarjs';
import border from './eslint-rules/border.mjs';
import noLiteralForConstant from './eslint-rules/no-literal-for-constant.mjs';
import { exceptionHasReason, fewMocks, titleSaysBehaviour } from './eslint-rules/tests-first.mjs';

/** Local rules (eslint-rules/), as the `tree-web` plugin. */
const treeWeb = {
  rules: {
    border,
    'no-literal-for-constant': noLiteralForConstant,
    'few-mocks': fewMocks,
    'exception-has-reason': exceptionHasReason,
    'title-says-behaviour': titleSaysBehaviour,
  },
};

/** Project rules as AST selectors; each held with 0 findings when it was added. */
const SELECTORS = [
  {
    selector:
      ":matches(Program, ExportNamedDeclaration) > VariableDeclaration > VariableDeclarator[init.type='TSAsExpression'][init.typeAnnotation.typeName.name='const'][init.expression.type=/^(ObjectExpression|ArrayExpression)$/][id.name!=/^[A-Z][A-Z0-9_]*$/]",
    message: 'An `as const` set is named in UPPER_CASE (RUN_STATE.DONE, MSG_STATE).',
  },
  {
    selector:
      ":function:has(> Identifier.params[name='root']):has(> Identifier.params[name='s']):not([params.0.name='root'][params.1.name='s'])",
    message: 'A session helper takes (root, s, …) first.',
  },
  {
    selector:
      'Literal[value=/\\b(pkill|killall)\\b/], TemplateElement[value.raw=/\\b(pkill|killall)\\b/]',
    message: 'No pkill/killall: stop a process by its saved PID.',
  },
  {
    selector:
      "CallExpression[callee.object.name='process'][callee.property.name='kill'][arguments.0.type!='Identifier']:not([arguments.0.type='UnaryExpression'][arguments.0.argument.property.name='pid']):not([arguments.0.property.name='pid'])",
    message: 'process.kill takes a saved pid (a variable, child.pid or -child.pid).',
  },
];

/** A test that doesn't run proves nothing. `skipIf` may: it depends on the machine, and the result shows it. */
const SKIPPED = [
  'MemberExpression[object.name=/^(it|test|describe)$/][property.name=/^(skip|only|todo)$/]',
  'CallExpression[callee.name=/^(xit|xtest|xdescribe|fit|fdescribe)$/]',
].map((selector) => ({
  selector,
  message: 'No skipped, single or planned test: make it run, or remove it.',
}));

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/vendor/**', '**/*.js', '**/*.mjs'] },
  {
    files: ['plugins/tree-web/skills/tree-web/scripts/**/*.ts', 'dev/tree-web-workspace/**/*.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { '@typescript-eslint': tseslint.plugin, sonarjs, 'tree-web': treeWeb },
    rules: {
      // No any, anywhere.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/no-dynamic-delete': 'error',
      // An `as` may not narrow a type (`JSON.parse(x) as Run`, `el as HTMLInputElement`): JSON that
      // enters is validated (a Joi schema or a type guard), a union is narrowed by a check.
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
      'no-control-regex': 'error',
      // Names.
      '@typescript-eslint/naming-convention': [
        'error',
        { selector: 'variable', modifiers: ['destructured'], format: null },
        {
          selector: 'variable',
          format: ['camelCase', 'UPPER_CASE', 'PascalCase'],
          leadingUnderscore: 'allow',
        },
        { selector: 'function', format: ['camelCase'] },
        { selector: 'parameter', modifiers: ['destructured'], format: null },
        { selector: 'parameter', format: ['camelCase'], leadingUnderscore: 'allow' },
        { selector: 'typeLike', format: ['PascalCase'] },
        { selector: 'enumMember', format: ['UPPER_CASE', 'PascalCase'] },
        {
          selector: ['classProperty', 'classMethod', 'accessor'],
          format: ['camelCase'],
          leadingUnderscore: 'allow',
        },
      ],
      'no-restricted-syntax': ['error', ...SELECTORS],
      'sonarjs/no-identical-functions': 'error',
      // A fixed set's value is compared through its constant (RUN_STATE.DONE), not 'done'.
      'tree-web/no-literal-for-constant': 'error',
      // The app and the agent part take nothing of each other's, and shared/ nothing of either.
      'tree-web/border': 'error',
      // The same string 3 times in one file is a named constant. Not counted: strings
      // under 10 characters or of word characters only, object keys (an h() prop 'aria-label': …),
      // types and imports.
      'sonarjs/no-duplicate-string': ['error', { threshold: 3 }],
      // A number other than -1, 0, 1 or 2 is a named constant: HTTP.NOT_FOUND,
      // MS_PER_SECOND, SHORT_SHA in wire.ts; a wait, a limit or a radix in its own module. Not
      // counted: array and type indexes, enums, numeric literal types, readonly class properties,
      // parseInt's radix and an object's values (`{ OK: 0, FAILED: 1 }`, how a set is named); a
      // constant is a `const`, not a `let`.
      '@typescript-eslint/no-magic-numbers': [
        'error',
        {
          ignore: [-1, 0, 1, 2],
          ignoreArrayIndexes: true,
          ignoreEnums: true,
          ignoreNumericLiteralTypes: true,
          ignoreTypeIndexes: true,
          ignoreReadonlyClassProperties: true,
          enforceConst: true,
        },
      ],
      // Report only: where the code is hard to follow.
      'sonarjs/cognitive-complexity': ['warn', 15],
      complexity: ['warn', 20],
      'max-lines-per-function': ['warn', { max: 80, skipBlankLines: true, skipComments: true }],
      'max-params': ['warn', 4],
    },
  },
  {
    files: ['**/*.test.ts', '**/*.suite.ts'],
    rules: {
      // Tests first, on the real code.
      'tree-web/few-mocks': 'error',
      'tree-web/exception-has-reason': 'error',
      'tree-web/title-says-behaviour': 'warn',
      'no-restricted-syntax': ['error', ...SELECTORS, ...SKIPPED],
      // Tests assert the wire value, so they may compare raw strings.
      'tree-web/no-literal-for-constant': 'off',
      // …and repeat them on purpose.
      'sonarjs/no-duplicate-string': 'off',
      // `expect(promise).rejects` without `await` never fails its test.
      'sonarjs/async-test-assertions': 'error',
      'max-lines-per-function': 'off',
      // Tests build fixtures and read their own records back; a wrong shape fails the test.
      '@typescript-eslint/no-unsafe-type-assertion': 'off',
      // …and assert wire values: a status, a port, a count, a time.
      '@typescript-eslint/no-magic-numbers': 'off',
    },
  },
);
