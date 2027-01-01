import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['front/assets/dashboard.js', 'front/assets/uml-worker.js'] },
  js.configs.recommended,
  {
    files: ['front/**/*.jsx'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      // JSX のタグ名は ESLint 本体の変数参照に含まれない。
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z]', argsIgnorePattern: '^[A-Z]' }],
    },
  },
  { files: ['**/*.mjs'], languageOptions: { globals: globals.nodeBuiltin } },
  { files: ['front/**/*.js'], languageOptions: { globals: globals.browser } },
];
