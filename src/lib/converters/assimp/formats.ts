import { assimpCapabilities } from "libassimp/capabilities";
import { FormatInfo } from "../converter.svelte";
import { applyPriorities } from "../priority";
import { AMBIGUOUS_MODEL_EXTS } from "./model-entries";

// register all import/export extensions, with the canonical extension as the key
const importExts = new Set<string>(
	Object.values(assimpCapabilities.import).map((info) => info.extension),
);
const exportExts = new Map<string, string>(
	Object.values(assimpCapabilities.export).map((info) => [
		info.extension,
		info.id as string,
	]),
);

// combine import and export extensions, filter out duplicates and ambiguous extensions, and sort them
const all = [...importExts, ...exportExts.keys()]
	.filter((ext) => !AMBIGUOUS_MODEL_EXTS.has(ext) && !ext.includes("."))
	.filter((ext, i, arr) => arr.indexOf(ext) === i);

export const assimpFormats: FormatInfo[] = applyPriorities(
	"assimp",
	all.map((ext) => {
		const fromSupported = importExts.has(ext);
		const toSupported = exportExts.has(ext);
		return new FormatInfo(ext, fromSupported, toSupported);
	}),
);
