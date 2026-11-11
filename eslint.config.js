import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({ ...config, files: ["**/*.ts", "**/*.tsx"] })),
  {
    ignores: [
      "**/dist/**",
      "**/lib/**",
      "**/coverage/**",
      "**/node_modules/**",
      "docs/blueprint/**",
      // Bundled upstream knowledge is vendored verbatim and hashed by the parity
      // checks, so it is never ours to restyle.
      "packages/knowledge/**",
      "release/**",
      "参考项目/**",
      // Local probe/verification artifacts are not part of the package.
      ".tmp/**",
      // Workflow runner drafts/run artifacts (session-local tooling, not repo code).
      ".zcode/**"
    ]
  },
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.lint.json"],
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-misused-promises": "off"
    }
  },
  {
    files: [
      "**/test/**/*.{ts,tsx}",
      "**/tests/**/*.{ts,tsx}",
      "**/*.config.ts",
      "scripts/**/*.ts",
      "tests/**/*.ts",
      "vitest.workspace.ts",
      "playwright.config.ts"
    ],
    ...tseslint.configs.disableTypeChecked
  }
);
