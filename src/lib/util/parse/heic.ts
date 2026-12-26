// TODO: handle multiple images in HEIC?
export async function renderHeicToPng(buffer: Uint8Array): Promise<Uint8Array> {
	const libheif = (await import("libheif-js/wasm-bundle")).default;
	const { encode } = await import("fast-png");

	const decoder = new libheif.HeifDecoder();
	const images = decoder.decode(buffer);
	if (!images || images.length === 0)
		throw new Error("No images found in HEIC file");

	const image = images[0];
	const width = image.get_width();
	const height = image.get_height();

	const imageData = new Uint8ClampedArray(width * height * 4);
	await new Promise<void>((resolve, reject) => {
		image.display({ data: imageData, width, height }, (displayData) => {
			if (!displayData) {
				reject(new Error("HEIF processing error"));
				return;
			}
			resolve();
		});
	});

	const png = encode({
		width,
		height,
		data: imageData,
		channels: 4,
	});

	return new Uint8Array(png);
}
