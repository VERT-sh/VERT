// can't identify the model file by extension alone
export const AMBIGUOUS_MODEL_EXTS = new Set([
	"xml",
	"zae",
	"mesh",
	"pk3",
	"3d",
	"uc",
	"mot",
	"sib",
	"csm",
	"bvh",
]);

// sidecars that may appear alongside a model file in an archive
const SIDECAR_EXTS = new Set([
	// geometry / material sidecars
	"bin",
	"mtl",
	"materials",
	"qbt",
	"group",
	"texturelist",
	// textures & images
	"png",
	"jpg",
	"jpeg",
	"tga",
	"bmp",
	"tif",
	"tiff",
	"gif",
	"webp",
	"hdr",
	"exr",
	"dds",
	"ktx",
	"ktx2",
	"ico",
	"jpe",
	"jfif",
	// companion docs
	"txt",
	"md",
	"csv",
]);

// checks if the filename has an extension that is a known model extension and not ambiguous
export function isModelEntry(
	filename: string,
	importExts: Set<string>,
): boolean {
	const base = filename.replace(/\\/g, "/").split("/").pop() ?? filename;
	const dot = base.lastIndexOf(".");
	if (dot === -1) return false;
	const ext = base.slice(dot + 1).toLowerCase();
	return importExts.has(ext) && !AMBIGUOUS_MODEL_EXTS.has(ext);
}

// checks if the filename has an extension that is a known sidecar extension and not a model extension
export function isSidecarEntry(
	filename: string,
	modelExts: Set<string>,
): boolean {
	const base = filename.replace(/\\/g, "/").split("/").pop() ?? filename;
	const dot = base.lastIndexOf(".");
	if (dot === -1) return false;
	const ext = base.slice(dot + 1).toLowerCase();
	if (modelExts.has(ext)) return false; // a second model, not a sidecar
	return SIDECAR_EXTS.has(ext);
}
