import core from "ultracite/eslint/core";
import jest from "ultracite/eslint/jest";
import react from "ultracite/eslint/react";
import { pengaman } from "./eslint.aman.mjs";

export default [
  ...core,
  ...react,
  ...jest,
  ...pengaman,
  {
    files: ["src/**/*.{js,jsx}"],
    settings: {
      "import-x/resolver": { typescript: { project: "./jsconfig.json" } },
    },
  },
];
