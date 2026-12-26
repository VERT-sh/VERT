import type { WorkerMessage } from "#lib/types";
import type { ConversionSettings } from "#lib/types/conversion-settings";
import { formatError } from "#lib/util/error";
import Vips from "wasm-vips";
import vipsWasm from "wasm-vips/vips.wasm?url";

type VipsInstance = Awaited<ReturnType<typeof Vips>>;
type VipsImage = ReturnType<VipsInstance["Image"]["newFromBuffer"]>;

const WASM_URLS: Record<string, string> = {
	"vips.wasm": vipsWasm,
};

// note: dynamic libraries still cause wasm-vips to take a long time to (or never) initialize, imagemagick handles all these anyways
// TODO: check if this is actually true now, issue i had while troubleshooting wasn't this
const DYNAMIC_LIBRARIES: string[] = [];

const NO_QUALITY = new Set([".gif", ".svg", ".svgz", ".ppm", ".pnm"]);
const OPAQUE = new Set([".jpg", ".jpeg", ".jpe", ".jfif", ".ppm", ".pnm"]);

const COLOURSPACES: Record<string, string> = {
	srgb: "srgb",
	rgb: "rgb",
	cmyk: "cmyk",
	lab: "lab",
	xyz: "xyz",
	gray: "b-w",
};

const BAND_FORMATS: Record<string, string> = {
	8: "uchar",
	16: "ushort",
	32: "float",
};

let vips: VipsInstance | null = null;
let vipsPromise: Promise<VipsInstance> | null = null;
let initialized = false;

const loadVips = (): Promise<VipsInstance> => {
	return (vipsPromise ??= Vips({
		dynamicLibraries: DYNAMIC_LIBRARIES,
		locateFile: (name: string) =>
			new URL(WASM_URLS[name] ?? name, import.meta.url).href,
		workaroundCors: true,
	}).catch((err) => {
		throw new Error(
			`wasm-vips failed to initialise (is the page cross-origin isolated?): ${err}`,
		);
	}));
};

const conversionOptions = (
	to: string,
	settings: ConversionSettings,
): Record<string, unknown> => {
	const options: Record<string, unknown> = {};

	if (!settings.metadata || settings.metadata === "false")
		options.strip = true;

	const quality = Number(settings.quality ?? settings.compression);
	if (!Number.isNaN(quality) && quality > 0 && !NO_QUALITY.has(to))
		options.Q = Math.min(100, quality);

	return options;
};

const handleMessage = async (
	message: WorkerMessage,
): Promise<Partial<WorkerMessage>> => {
	switch (message.type) {
		case "load": {
			try {
				vips = await loadVips();
				initialized = true;
				return { type: "loaded" };
			} catch (err) {
				return { type: "error", error: formatError(err) };
			}
		}
		case "convert": {
			if (!initialized || !vips)
				return { type: "error", error: "wasm-vips not initialized" };

			const to = message.to.startsWith(".")
				? message.to.toLowerCase()
				: `.${message.to.toLowerCase()}`;
			const from = message.input.from;

			const settings = JSON.parse(
				message.conversionSettings || "{}",
			) as ConversionSettings;

			let buffer = new Uint8Array(
				await message.input.file.arrayBuffer(),
			);

			if (from === ".heic" || from === ".heif") {
				try {
					const { renderHeicToPng } = await import(
						"#lib/util/parse/heic"
					);
					const pngBytes = await renderHeicToPng(buffer);
					if (to === ".png") {
						return { type: "finished", output: pngBytes };
					}
					buffer = pngBytes;
				} catch (err) {
					return {
						type: "error",
						error: `Failed to parse HEIC with libheif: ${formatError(err)}`,
					};
				}
			}

			let image: VipsImage | null = null;
			let flattened: VipsImage | null = null;
			let resized: VipsImage | null = null;
			let colourspace: VipsImage | null = null;
			let cast: VipsImage | null = null;

			try {
				image = vips.Image.newFromBuffer(buffer);

				// re-read with every page/frame if the image is animated
				if (image.getTypeof("n-pages") > 0) {
					image.delete();
					image = vips.Image.newFromBuffer(buffer, "[n=-1]");
				}

				// resize image
				const width = Number(settings.width) || 0;
				const height = Number(settings.height) || 0;
				if (width > 0 || height > 0) {
					const mode = settings.resizeMode ?? "contain";
					const targetWidth = width || image.width;
					const targetHeight = height || image.height;

					if (mode === "stretch") {
						resized = image.resize(targetWidth / image.width, {
							vscale: targetHeight / image.height,
						});
					} else {
						resized = image.thumbnailImage(targetWidth, {
							height: targetHeight,
							crop: mode === "cover" ? "attention" : "none",
						});
					}
				}
				let source = resized ?? image;

				// colour space conversion
				const space = COLOURSPACES[settings.colorSpace as string];
				if (space) {
					colourspace = source.colourspace(space);
					source = colourspace;
				}

				// bit depth / band format
				const bandFormat = BAND_FORMATS[String(settings.depth ?? "")];
				if (bandFormat) {
					cast = source.cast(bandFormat);
					source = cast;
				}

				// flatten transparency when the target can't store alpha or the user opted out
				const keepAlpha = settings.transparency !== false;
				if ((!keepAlpha || OPAQUE.has(to)) && source.hasAlpha()) {
					flattened = source.flatten({ background: [255, 255, 255] });
					source = flattened;
				}

				const result = source.writeToBuffer(
					to,
					conversionOptions(to, settings),
				);

				return { type: "finished", output: result };
			} catch (err) {
				return {
					type: "error",
					error: `vips failed to convert ${from} to ${to}: ${formatError(err)}`,
				};
			} finally {
				cast?.delete();
				colourspace?.delete();
				flattened?.delete();
				resized?.delete();
				image?.delete();
			}
		}
		default:
			return { type: "error", error: "Unknown message type" };
	}
};

if (self.name !== "em-pthread")
	onmessage = async (e: MessageEvent<WorkerMessage>) => {
		const message = e.data;
		try {
			const res = await handleMessage(message);
			if (!res) return;
			postMessage({ ...res, id: message.id });
		} catch (err) {
			postMessage({
				type: "error",
				error: formatError(err),
				id: message.id,
			});
		}
	};
