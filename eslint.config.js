import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import svelte from "eslint-plugin-svelte";
import { defineConfig } from "eslint/config";
import globals from "globals";
import ts from "typescript-eslint";

export default defineConfig(
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs["flat/recommended"],
	prettier,
	...svelte.configs["flat/prettier"],
	{
		languageOptions: {
			globals: {
				...globals.browser,
				...globals.node,
			},
		},
	},
	{
		files: ["**/*.svelte", "**/*.svelte.ts", "**/*.svelte.js"],

		languageOptions: {
			parserOptions: {
				parser: ts.parser,
			},
		},
	},
	{
		ignores: [
			"build/",
			".svelte-kit/",
			"dist/",
			"src/lib/paraglide/",
			"testing/",
		],
	},
	{
		files: ["**/*.ts", "**/*.svelte.ts", "**/*.svelte"],
		rules: {
			"svelte/no-at-html-tags": "off",
			"svelte/valid-compile": "off",
		},
	},
);
