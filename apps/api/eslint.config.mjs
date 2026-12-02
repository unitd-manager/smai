import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["src/generated/**"] },
  ...tseslint.configs.recommended,
  {
  files: ["**/*.ts"],
  rules: {
    "@typescript-eslint/no-non-null-assertion": "off",
  },
  },
);
