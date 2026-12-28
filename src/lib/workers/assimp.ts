import { isModelEntry } from "#lib/converters/assimp/model-entries";
import type { WorkerMessage } from "#lib/types";
import { formatError } from "#lib/util/error";
import { fileStem } from "#lib/util/file.ts";
import { unzipSync, zipSync } from "fflate";
import type { AssimpFile, ExportFormat, ResolveFile } from "libassimp";

type LibassimpModule = typeof import("libassimp");

let assimp: LibassimpModule | null = null;
let assimpPromise: Promise<LibassimpModule> | null = null;

const loadAssimp = (): Promise<LibassimpModule> => {
	return (assimpPromise ??= import("libassimp").catch((err) => {
		throw new Error(`libassimp failed to load: ${formatError(err)}`);
	}));
};

const handleMessage = async (
	message: WorkerMessage,
): Promise<Partial<WorkerMessage>> => {
	switch (message.type) {
		case "load": {
			try {
				assimp = await loadAssimp();
				return { type: "loaded" };
			} catch (err) {
				return { type: "error", error: formatError(err) };
			}
		}
		case "convert": {
			if (!assimp) {
				return { type: "error", error: "libassimp not initialized" };
			}
			try {
				const to = message.to.toLowerCase();
				const input = message.input;
				const fileBuffer = new Uint8Array(
					await input.file.arrayBuffer(),
				);

				// only a sidecar archive if its a real zip file, not something zip-based (e.g. 3mf/usdz)
				let entries: Record<string, Uint8Array> | null = null;
				if (
					input.file.name.toLowerCase().endsWith(".zip") &&
					fileBuffer.length > 4 &&
					fileBuffer[0] === 0x50 &&
					fileBuffer[1] === 0x4b &&
					fileBuffer[2] === 0x03 &&
					fileBuffer[3] === 0x04
				) {
					try {
						entries = unzipSync(fileBuffer);
					} catch {
						// invalid zip, treat as single file to convert
					}
				}

				const modelExts = new Set(
					Object.values(assimp.assimpCapabilities.import).map(
						(i) => i.extension,
					),
				);

				let mainName = input.file.name;
				let mainBytes = fileBuffer;
				let resolve: ResolveFile | undefined;

				if (entries) {
					const modelEntries = Object.entries(entries).filter(
						([name]) => isModelEntry(name, modelExts),
					);
					if (modelEntries.length === 0) {
						throw new Error(
							"No 3D model found inside the zip archive.",
						);
					}
					if (modelEntries.length > 1) {
						throw new Error(
							"Multiple 3D models found inside the zip archive, convert each one separately.",
						);
					}
					const [modelEntryName, modelEntryBytes] = modelEntries[0];
					mainName = modelEntryName;
					mainBytes = new Uint8Array(modelEntryBytes);

					resolve = (name: string) => {
						const lower = name.toLowerCase();
						const base = lower.split("/").pop() ?? lower;
						for (const [key, val] of Object.entries(entries!)) {
							const keyLower = key.toLowerCase();
							if (
								keyLower === lower ||
								(keyLower.split("/").pop() ?? keyLower) === base
							) {
								return new Uint8Array(val);
							}
						}
						return undefined;
					};
				}

				// map the target extension to libassimp's canonical export id
				const targetExt = to.slice(1);
				const targetFormat = Object.values(
					assimp.assimpCapabilities.export,
				).find((info) => info.extension === targetExt);
				if (!targetFormat) {
					throw new Error(`Unsupported target format: ${to}`);
				}
				const targetId = targetFormat.id as ExportFormat;

				const assimpInput: AssimpFile = {
					name: mainName,
					bytes: mainBytes,
				};
				const { files } = await assimp.convert(assimpInput, {
					to: targetId,
					resolve,
				});
				if (!files || files.length === 0) {
					throw new Error("libassimp produced no output");
				}

				// name output file after input filename, not inner entry
				const outputStem = fileStem(input.file.name) || "model";

				if (files.length === 1) {
					const out = files[0];
					const outName = `${outputStem}${to}`;
					return {
						type: "finished",
						output: new Uint8Array(
							out.bytes,
						) as unknown as Uint8Array<ArrayBuffer>,
						outputName: outName,
					};
				}

				const zipInput: Record<string, Uint8Array> = {};
				for (const f of files) {
					zipInput[f.name] = new Uint8Array(f.bytes);
				}
				const zipped = zipSync(zipInput);
				return {
					type: "finished",
					output: new Uint8Array(
						zipped,
					) as unknown as Uint8Array<ArrayBuffer>,
					outputName: `${outputStem}.zip`,
					zip: true,
				};
			} catch (err) {
				return {
					type: "error",
					error: `assimp failed to convert: ${formatError(err)}`,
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
