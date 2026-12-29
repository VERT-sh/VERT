import { FormatInfo } from "../converter.svelte";

const PRIORITY = 6;

export const fonteditorFormats: FormatInfo[] = [
	new FormatInfo("ttf", true, true, true, PRIORITY),
	new FormatInfo("otf", true, false, true, PRIORITY),
	new FormatInfo("woff", true, true, true, PRIORITY),
	new FormatInfo("woff2", true, true, true, PRIORITY),
	new FormatInfo("eot", true, true, true, PRIORITY),
];
