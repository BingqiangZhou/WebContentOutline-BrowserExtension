import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: ['.output/**', '.wxt/**', 'node_modules/**', 'dist/**', 'branding/**', 'docs/**', 'tests/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.webextensions },
    },
    rules: {
      // Modernisation guardrails (legacy IIFE-era code is being migrated off these).
      'no-var': 'error',
      'prefer-const': 'error',
      // ES modules are always strict; the directive is redundant noise.
      strict: ['error', 'never'],
      // A bare `catch {}` hides real bugs. Handle, log via debug(), or document why it is safe
      // to ignore (a comment inside the block satisfies this rule).
      'no-empty': ['error', { allowEmptyCatch: false }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
    },
  },
  {
    // wxt auto-imports (defineContentScript, defineBackground, …) are ambient in entrypoints.
    files: ['entrypoints/**/*.ts'],
    languageOptions: {
      globals: { defineContentScript: 'readonly', defineBackground: 'readonly' },
    },
  },
  {
    // Test mocks intentionally stub loose browser shapes.
    files: ['checks/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'no-empty': 'off',
    },
  },
  {
    files: ['wxt.config.ts', 'vitest.config.ts'],
    languageOptions: { globals: globals.node },
    rules: { 'no-empty': 'off' },
  }
);
