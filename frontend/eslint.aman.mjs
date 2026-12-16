// Kontrak lint CI yang sudah ada. Preset penuh memakai penjaga yang sama.
import react from "eslint-plugin-react";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export const pengaman = [
  { ignores: ["build/**", "node_modules/**", "public/**"] },
  {
    files: ["src/**/*.{js,jsx}"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, process: "readonly" },
    },
    plugins: { react, "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      // Komponen atau identifier tak terdefinisi pernah melumpuhkan peta.
      "react/jsx-no-undef": "error",
      "no-undef": "error",
      // Jaga akses const/let sebelum inisialisasi, termasuk di dalam callback.
      "no-use-before-define": [
        "error",
        { classes: false, functions: false, variables: true },
      ],
    },
  },
  {
    files: [
      "src/**/*.test.{js,jsx}",
      "src/**/__tests__/**/*.{js,jsx}",
      "src/setupTests.js",
      "src/uji/**/*.{js,jsx}",
    ],
    languageOptions: { globals: { ...globals.jest, ...globals.node } },
  },
];

export default [
  ...pengaman,
  {
    files: ["src/**/*.{js,jsx}"],
    rules: { "react-hooks/exhaustive-deps": "warn" },
  },
];
