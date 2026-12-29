import type { WorkerMessage } from "#lib/types";
import type { ConversionSettings } from "#lib/types/conversion-settings";
import { formatError } from "#lib/util/error";
import {
	AlphaAction,
	ColorSpace,
	initializeImageMagick,
	initializeImageMagickx64,
	MagickColor,
	MagickFormat,
	MagickGeometry,
	MagickImage,
	MagickImageCollection,
	MagickReadSettings,
	type IMagickImage,
	type IMagickImageCollection,
} from "@imagemagick/magick-wasm";
import { makeZip } from "client-zip";

let magickInitialized = false;

self.postMessage({ type: "ready", id: "0" });

// formats requiring special parsing/handling we do
let dicomPromise: Promise<typeof import("#lib/util/parse/dicom")> | null = null;
let aniPromise: Promise<typeof import("#lib/util/parse/ani")> | null = null;
let icnsPromise: Promise<typeof import("vert-wasm")> | null = null;

const handleMessage = async (
	message: WorkerMessage,
): Promise<Partial<WorkerMessage>> => {
	switch (message.type) {
		case "load": {
			try {
				if (!message.wasm || !(message.wasm instanceof ArrayBuffer)) {
					throw new Error(
						`Invalid WASM data: ${typeof message.wasm}`,
					);
				}

				const wasmBytes = new Uint8Array(message.wasm);

				const initialize = message.x64
					? initializeImageMagickx64
					: initializeImageMagick;
				await initialize(wasmBytes);
				magickInitialized = true;
				return { type: "loaded" };
			} catch (error) {
				return {
					type: "error",
					error: `error loading magick-wasm: ${formatError(error)}`,
				};
			}
		}
		case "convert": {
			if (!magickInitialized) {
				return { type: "error", error: "magick-wasm not initialized" };
			}

			if (!message.to.startsWith(".")) message.to = `.${message.to}`;
			message.to = message.to.toLowerCase();
			const outputExtension = message.to;
			if (message.to === ".jfif") message.to = ".jpeg";

			let to = message.to;
			let from = message.input.from;
			if (from === ".jfif") from = ".jpeg";
			if (from === ".fit") from = ".fits";
			if (to === ".fit") to = ".fits";

			console.log(JSON.stringify(message, null, 2));
			const conversionSettings = JSON.parse(
				message.conversionSettings || "{}",
			) as ConversionSettings;
			const buffer = await message.input.file.arrayBuffer();

			const specialResult = await handleSpecialOutput(
				from,
				to,
				buffer,
				conversionSettings,
				outputExtension,
			);
			if (specialResult) return specialResult;

			const parsedInput = await handleSpecialInput(from, buffer);
			if (parsedInput && to === ".png") {
				return {
					type: "finished",
					output: parsedInput,
				};
			}
			const img = parsedInput
				? MagickImage.create(
						parsedInput,
						new MagickReadSettings({ format: MagickFormat.Png }),
					)
				: MagickImage.create(
						new Uint8Array(buffer),
						new MagickReadSettings({
							format: from.slice(1).toUpperCase() as MagickFormat,
						}),
					);

			const converted = await magickConvert(img, to, conversionSettings);

			return {
				type: "finished",
				output: converted,
			};
		}
		default:
			return { type: "error", error: "Unknown message type" };
	}
};

const zipResult = async (files: Parameters<typeof makeZip>[0]) => ({
	type: "finished" as const,
	output: new Uint8Array(await new Response(makeZip(files)).arrayBuffer()),
	zip: true as const,
});

const convertCollectionToZip = async (
	collection: IMagickImageCollection,
	to: string,
	conversionSettings: ConversionSettings,
	outputExtension: string,
) => {
	async function* files() {
		const digits = String(collection.length).length;
		for (const [index, frame] of collection.entries()) {
			const name = conversionSettings.animationFrames
				? `frame-${String(index + 1).padStart(digits, "0")}${outputExtension}`
				: `image${index}${to}`;
			yield {
				name,
				input: await magickConvert(frame, to, conversionSettings),
			};
		}
	}
	return zipResult(files());
};

const loadDicomHelpers = async () =>
	(dicomPromise ??= import("#lib/util/parse/dicom"));

const loadAniHelpers = async () =>
	(aniPromise ??= import("#lib/util/parse/ani"));

const loadIcnsHelpers = async () => (icnsPromise ??= import("vert-wasm"));

// formats that require an external library to parse
const handleSpecialInput = async (
	from: string,
	buffer: ArrayBuffer,
): Promise<Uint8Array | null> => {
	if (from === ".dcm") {
		try {
			const { renderDicomToPng } = await loadDicomHelpers();
			return await renderDicomToPng(new Uint8Array(buffer));
		} catch (error) {
			throw new Error(`Failed to parse DICOM: ${formatError(error)}`, {
				cause: error,
			});
		}
	}

	if (from === ".heic" || from === ".heif") {
		try {
			const { renderHeicToPng } = await import("#lib/util/parse/heic");
			return await renderHeicToPng(new Uint8Array(buffer));
		} catch (error) {
			// fall back to ImageMagick's HEIC decoder as a last resort
			console.error(
				`error parsing HEIC with libheif: ${formatError(error)}`,
			);
			return null;
		}
	}

	// if (whatever other formats need special parsing)

	return null;
};

const handleSpecialOutput = async (
	from: string,
	to: string,
	buffer: ArrayBuffer,
	conversionSettings: ConversionSettings,
	outputExtension: string,
): Promise<Partial<WorkerMessage> | null> => {
	// converting multi-image formats to individual files
	const collectionFormats: Record<string, MagickFormat> = {
		...(conversionSettings.animationFrames
			? { ".avif": MagickFormat.Avif, ".jxl": MagickFormat.Jxl }
			: {}),
		".apng": MagickFormat.APng,
		".gif": MagickFormat.Gif,
		".webp": MagickFormat.WebP,
		".ico": MagickFormat.Ico,
		".mpo": MagickFormat.Mpo,
	};
	const collectionFormat = collectionFormats[from];
	if (collectionFormat !== undefined) {
		const collection = MagickImageCollection.create();
		try {
			if (from === ".apng") {
				const { decodeApngFrames } = await import("./apng-frames");
				for await (const frame of decodeApngFrames(
					new Uint8Array(buffer),
				)) {
					collection.push(MagickImage.create(frame));
				}
			} else {
				collection.read(
					new Uint8Array(buffer),
					new MagickReadSettings({ format: collectionFormat }),
				);
			}
			console.log(
				`read ${collection.length} images from ${collectionFormat}`,
			);

			if (conversionSettings.animationFrames) {
				if (from !== ".apng") collection.coalesce();
			} else if ([".gif", ".webp", ".apng"].includes(from)) {
				if (collection.length === 1)
					return {
						type: "finished",
						output: await magickConvert(
							collection[0],
							to,
							conversionSettings,
						),
					};

				// converting from animated format to another animated format
				// APNG does not work on magick-wasm since it needs ffmpeg built-in (not in magick-wasm) - should pass into ffmpeg.wasm instead
				if (to === ".gif" || to === ".webp") {
					const format =
						to === ".gif" ? MagickFormat.Gif : MagickFormat.WebP;
					const result = await new Promise<Uint8Array>((resolve) => {
						collection.write(format, (output) => {
							resolve(structuredClone(output));
						});
					});
					return { type: "finished", output: result };
				}
			}

			return await convertCollectionToZip(
				collection,
				to,
				conversionSettings,
				outputExtension,
			);
		} finally {
			collection.dispose();
		}
	}

	if (from === ".ani") {
		console.log("Parsing ANI file");
		try {
			const { parseAni } = await loadAniHelpers();
			const parsedAni = parseAni(new Uint8Array(buffer));
			const files: File[] = [];

			await Promise.all(
				parsedAni.images.map(async (img, i) => {
					const blob = await magickConvert(
						MagickImage.create(
							img,
							new MagickReadSettings({
								format: MagickFormat.Ico,
							}),
						),
						to,
						conversionSettings,
					);
					files.push(
						new File([new Uint8Array(blob)], `image${i}${to}`),
					);
				}),
			);

			return await zipResult(files);
		} catch (error) {
			return {
				type: "error",
				error: `Failed to parse ANI: ${formatError(error)}`,
			};
		}
	}

	if (from === ".icns") {
		const { parseIcns } = await loadIcnsHelpers();
		const icns: Uint8Array[] = parseIcns(new Uint8Array(buffer));
		if (typeof icns === "string") {
			return {
				type: "error",
				error: `Failed to read ICNS -- ${icns}`,
			};
		}

		const formats = [
			MagickFormat.Png,
			MagickFormat.Jpeg,
			MagickFormat.Rgba,
			MagickFormat.Rgb,
		];
		const outputs: Uint8Array[] = [];
		for (const file of icns) {
			for (const format of formats) {
				try {
					const img = MagickImage.create(
						file,
						new MagickReadSettings({ format }),
					);
					const converted = await magickConvert(
						img,
						to,
						conversionSettings,
					);
					outputs.push(converted);
					break;
				} catch {
					continue;
				}
			}
		}

		return zipResult(
			outputs.map((input, index) => ({
				input,
				name: `image${index}${to}`,
			})),
		);
	}

	return null;
};

const magickConvert = async (
	img: IMagickImage,
	to: string,
	conversionSettings: ConversionSettings,
) => {
	let fmt = to.slice(1).toUpperCase();
	if (fmt === "JFIF") fmt = "JPEG";
	const singleSize = Boolean(conversionSettings?.singleSize);

	const width = Number(conversionSettings.width) || 0;
	const height = Number(conversionSettings.height) || 0;
	if (!singleSize && (width || height)) {
		const geometry = new MagickGeometry(width, height);

		geometry.ignoreAspectRatio =
			conversionSettings.resizeMode === "stretch";
		geometry.fillArea = conversionSettings.resizeMode === "cover";
		img.resize(geometry);

		if (conversionSettings.resizeMode === "cover" && width && height)
			img.crop(width, height);
	}

	const icons = ["ICO", "ICON", "CUR"]; // TODO: icns (1024x1024 max)
	if (icons.includes(fmt)) {
		if (singleSize) {
			// clamp to 256x256
			clampRes(img, 256);
		} else {
			// generate all standard sizes for icons
			const standardSizes = [16, 24, 32, 48, 64, 128, 256];

			let desired = Math.max(width, height);
			if (desired <= 0)
				desired = Math.max(img.width || 0, img.height || 0);

			if (desired <= 0) desired = Math.max(...standardSizes);
			if (desired > Math.max(...standardSizes))
				desired = Math.max(...standardSizes);

			const sizes = standardSizes.filter((s) => s <= desired);
			if (sizes.length === 0) sizes.push(Math.min(...standardSizes));

			const sourcePng = await new Promise<Uint8Array>((resolve) => {
				img.write(MagickFormat.Png, (o: Uint8Array) =>
					resolve(structuredClone(o)),
				);
			});

			console.log(`encoding sizes for ico: ${sizes.join(", ")}`);

			return await new Promise<Uint8Array>((resolve) => {
				MagickImageCollection.use((collection) => {
					for (const size of sizes) {
						const variant = MagickImage.create(
							sourcePng,
							new MagickReadSettings({
								format: MagickFormat.Png,
							}),
						);

						const scale =
							size / Math.max(variant.width, variant.height);
						const newW = Math.max(
							1,
							Math.round(variant.width * scale),
						);
						const newH = Math.max(
							1,
							Math.round(variant.height * scale),
						);
						variant.resize(newW, newH);

						collection.push(variant);
						console.log(
							`added size ${size}x${size} to MagickImageCollection`,
						);
					}

					collection.write(
						fmt as unknown as MagickFormat,
						(o: Uint8Array) => {
							resolve(structuredClone(o));
						},
					);
				});
			});
		}
	} else if (fmt === "RGF") clampRes(img, 254); // max 254x254

	const result = await new Promise<Uint8Array>((resolve, reject) => {
		try {
			// quality, depth, colorSpace, transparency, metadata
			const quality = conversionSettings.quality as number;
			const bitDepth = conversionSettings.depth;
			const colorSpace = conversionSettings.colorSpace as string;
			const transparency = conversionSettings.transparency as boolean;
			const metadata = conversionSettings.metadata as boolean;

			// magick-wasm automatically clamps (https://github.com/dlemstra/magick-wasm/blob/76fc6f2b0c0497d2ddc251bbf6174b4dc92ac3ea/src/magick-image.ts#L2480)
			if (quality) img.quality = quality;
			if (bitDepth && bitDepth !== "auto") img.depth = bitDepth;
			if (metadata === false) img.strip();
			if (colorSpace) {
				switch (colorSpace) {
					case "srgb":
						img.colorSpace = ColorSpace.sRGB;
						break;
					case "cmyk":
						img.colorSpace = ColorSpace.CMYK;
						break;
					case "adobe98":
						img.colorSpace = ColorSpace.Adobe98;
						break;
					case "prophoto":
						img.colorSpace = ColorSpace.ProPhoto;
						break;
					case "displayp3":
						img.colorSpace = ColorSpace.DisplayP3;
						break;
					case "xyz":
						img.colorSpace = ColorSpace.XYZ;
						break;
					case "lab":
						img.colorSpace = ColorSpace.Lab;
						break;
					case "gray":
						img.colorSpace = ColorSpace.Gray;
						break;
					// auto is default so do nothing
				}
			}
			if (transparency === false) {
				img.backgroundColor = new MagickColor(0, 0, 0, 255); // TODO: probably make it an option to set the bg colour
				img.alpha(AlphaAction.Remove);
			}

			img.write(fmt as unknown as MagickFormat, (o: Uint8Array) => {
				resolve(structuredClone(o));
			});
		} catch (error) {
			reject(error);
		}
	});

	return result;
};

const clampRes = (img: IMagickImage, maxSize: number) => {
	const w = img.width;
	const h = img.height;

	if (w > maxSize || h > maxSize) {
		const scale = maxSize / Math.max(w, h);
		const newW = Math.max(1, Math.round(w * scale));
		const newH = Math.max(1, Math.round(h * scale));

		img.resize(newW, newH);
	}
};

onmessage = async (e) => {
	const message = e.data;
	try {
		const res = await handleMessage(message);
		if (!res) return;
		postMessage({
			...res,
			id: message.id,
		});
	} catch (e) {
		postMessage({
			type: "error",
			error: formatError(e),
			id: message.id,
		});
	}
};
