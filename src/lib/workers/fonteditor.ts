import type { WorkerMessage } from "#lib/types";
import type { ConversionSettings } from "#lib/types/conversion-settings";
import { formatError } from "#lib/util/error";
import { fileExtension } from "#lib/util/file";
import { Font, woff2, type FontEditor } from "fonteditor-core";
import woff2WasmURL from "fonteditor-core/woff2/woff2.wasm?url";
import { deflate, inflate } from "pako";

// fake a window global so fonteditor-core's woff2.init() takes its browser branch
(globalThis as { window?: typeof globalThis }).window ??= globalThis;

// svg fonts are supported but for now we can't really handle both SVG fonts and regular magick/vectorizer conversions properly
type FontType = Exclude<FontEditor.FontType, "svg">;

const pakoDeflate = (data: number[]): number[] =>
	Array.from(deflate(Uint8Array.from(data)));
const pakoInflate = (data: number[]): number[] =>
	Array.from(inflate(Uint8Array.from(data)));

let ready: Promise<void> | null = null;

const log = (...msg: unknown[]) => console.log("[fonteditor]", ...msg);
const error = (...msg: unknown[]) => console.error("[fonteditor]", ...msg);

const load = () => (ready ??= woff2.init(woff2WasmURL).then(() => undefined));

const handleMessage = async (
	message: WorkerMessage,
): Promise<Partial<WorkerMessage>> => {
	switch (message.type) {
		case "load": {
			try {
				await load();
				log("fonteditor initialised");
				return { type: "loaded" };
			} catch (err) {
				ready = null;
				return {
					type: "error",
					error: `failed to initialise fonteditor: ${formatError(err)}`,
				};
			}
		}
		case "convert": {
			try {
				await load();
				const { hinting = false } = JSON.parse(
					message.conversionSettings || "{}",
				) as ConversionSettings;

				const from = fileExtension(message.input.from) as FontType;
				const to = fileExtension(message.input.to) as FontType;
				const data = await message.input.file.arrayBuffer();

				const font = Font.create(data, {
					type: from,
					hinting,
					inflate: pakoInflate,
				});
				font.optimize();
				font.compound2simple();
				font.sort();

				const output = new Uint8Array(
					font.write({
						type: to,
						hinting,
						deflate: pakoDeflate,
					}) as ArrayBuffer,
				);

				log(
					`converted ${message.input.name} from .${from} to .${to} (${data.byteLength} -> ${output.byteLength} bytes)`,
				);
				return { type: "finished", output };
			} catch (err) {
				error(`conversion failed: ${err}`);
				return {
					type: "error",
					error: `font conversion failed: ${formatError(err)}`,
				};
			}
		}
		default:
			return { type: "error", error: "Unknown message type" };
	}
};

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
