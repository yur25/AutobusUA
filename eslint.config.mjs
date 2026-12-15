import eslint from "@eslint/js";
import prettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

export default tseslint.config(
    {
        ignores: ["dist/**", "node_modules/**", "coverage/**"],
    },
    eslint.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ["performance/k6/**/*.js"],
        languageOptions: {
            globals: {
                __ENV: "readonly",
                __ITER: "readonly",
                __VU: "readonly",
            },
        },
    },
    prettier,
);
