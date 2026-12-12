import parser from '@typescript-eslint/parser';
import plugin from '@typescript-eslint/eslint-plugin';
export default [{
  files: ['backend/src/**/*.ts', 'frontend/src/**/*.ts', 'frontend/src/**/*.tsx', 'tests/**/*.ts'],
  ignores: ['**/dist/**', '**/node_modules/**', '**/*.js'],
  languageOptions: { parser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } },
  plugins: { '@typescript-eslint': plugin },
  rules: {
    'no-var': 'error',
    'no-constant-binary-expression': 'error',
    'no-unused-labels': 'error',
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
  },
}];
