// Nur eine Prüfung: Namen, die es nicht gibt. `npm run check:js` sieht lediglich Syntaxfehler.
import globals from 'globals';

export default [
  {ignores: ['frontend/vendor/**']},
  {
    files: ['frontend/**/*.js'],
    languageOptions: {ecmaVersion: 'latest', sourceType: 'module', globals: {...globals.browser}},
    linterOptions: {reportUnusedDisableDirectives: 'off'},
    rules: {'no-undef': 'error'},
  },
];
