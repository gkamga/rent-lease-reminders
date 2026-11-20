export default [
  { ignores: ['node_modules/**', 'coverage/**', 'private/**', 'artifacts/**'] },
  {
    files: ['**/*.mjs', 'src/**/*.gs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { process: 'readonly', console: 'readonly', URL: 'readonly' },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'eqeqeq': 'error',
      'curly': 'error',
    },
  },
  {
    files: ['src/**/*.gs'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        HtmlService: 'readonly',
        PropertiesService: 'readonly',
        Session: 'readonly',
        parseFoundationConfig_: 'readonly',
        requireOwner_: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^(doGet|getHealth|.*_)$' }],
    },
  },
];
