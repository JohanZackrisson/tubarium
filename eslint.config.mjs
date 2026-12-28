// npm run eslint: finds likely mistakes in the code. (npm run lint is Mozilla's checker for the built add-on.)
import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  // Built files, and .github/modernize/, which another tool makes.
  globalIgnores(['dist/', 'dist.new/', 'release/', 'signing/', 'artifacts/', '.github/modernize/']),
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  {
    plugins: { '@stylistic': stylistic },
    rules: {
      // async/await with try/catch instead of .then(), .catch() and .finally()
      'no-restricted-syntax': [
        'error',
        {
          selector: 'CallExpression > MemberExpression.callee[property.name=/^(then|catch|finally)$/]',
          message: 'Use await with try/catch instead.',
        },
      ],
      '@stylistic/max-len': ['error', { code: 120 }],
      // Brackets around the body of every if, else, for and while, also when it's one line.
      curly: ['error', 'all'],
      // === instead of ==, except "== null", which also covers undefined.
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      // { name } instead of { name: name }
      'object-shorthand': 'error',
    },
  },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      // const { left, out, ...rest } = object
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
    },
  },
  {
    // node:test waits for test() by itself.
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': ['error', {
        allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: 'test' }],
      }],
      // Stand-ins for async functions often have nothing to wait for.
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
);
