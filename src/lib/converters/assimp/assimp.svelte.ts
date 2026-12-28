import { m } from "#lib/paraglide/messages";
import { VertFile, type WorkerMessage } from "#lib/types";
import type { ConversionSettings } from "#lib/types/conversion-settings";
import { ToastManager } from "#lib/util/toast.svelte";
import AssimpWorker from "#lib/workers/assimp?worker&url";
import { browser } from "$app/env";
import { SvelteMap } from "svelte/reactivity";
import {
	Converter,
	formatDuration,
	waitForWorkerMessage,
	WORKER_LOAD_TIMEOUT,
} from "../converter.svelte";
import { assimpFormats } from "./formats";

export class AssimpConverter extends Converter {
	public name = "assimp";
	public ready = $state(false);

	private activeConversions = new SvelteMap<string, Worker>();

	private workerCancellation = new SvelteMap<Worker, AbortController>();

	public supportedFormats = assimpFormats;

	public readonly reportsProgress = false;

	constructor() {
		super();
		if (!browser) return;
		this.log(`created converter`);
	}

	protected async download(): Promise<void> {
		const worker = new Worker(AssimpWorker, { type: "module" });
		try {
			await waitForWorkerMessage(worker, {
				type: "loaded",
				timeout: WORKER_LOAD_TIMEOUT,
				post: () => {
					worker.postMessage({ type: "load", id: "init" });
				},
			});

			this.ready = true;
			this.status = "ready";
			this.log(`libassimp initialised`);
		} catch (err) {
			this.error(`failed to initialise libassimp: ${err}`);
			ToastManager.add({
				type: "error",
				message: m["workers.errors.assimp"](),
			});
			throw err;
		} finally {
			worker.terminate();
		}
	}

	public async convert(
		input: VertFile,
		to: string,
		settings: ConversionSettings,
	): Promise<VertFile> {
		await this.init();

		this.throwIfCancelled(input);

		this.trackConversion(input);
		this.log(`converting ${input.name} (${input.id}) to ${to}`);
		const startedAt = performance.now();

		const worker = new Worker(AssimpWorker, { type: "module" });
		this.activeConversions.set(input.id, worker);
		const cancellation = new AbortController();
		this.workerCancellation.set(worker, cancellation);

		try {
			worker.postMessage({ type: "load", id: input.id });
			await waitForWorkerMessage(worker, {
				type: "loaded",
				timeout: WORKER_LOAD_TIMEOUT,
				signal: cancellation.signal,
			});

			const convertMsg: WorkerMessage = {
				type: "convert",
				id: input.id,
				input: {
					file: input.file,
					name: input.name,
					from: input.from,
					to: input.to,
				},
				to,
				conversionSettings: JSON.stringify({
					...(await this.getDefaultSettings(input)),
					...settings,
				}),
			};
			worker.postMessage(convertMsg);

			const res = await waitForWorkerMessage(worker, {
				signal: cancellation.signal,
			});
			if (res.type === "finished") {
				this.log(
					`converted ${input.name} (${input.id}) to ${to} in ${formatDuration(performance.now() - startedAt)}`,
				);
				const outputName = res.outputName || input.name;
				return new VertFile(
					new File([res.output as unknown as BlobPart], outputName),
					res.zip ? ".zip" : to,
				);
			}

			if (res.type === "error") throw new Error(res.error);

			throw new Error("Unknown message type");
		} catch (err) {
			this.error(`conversion failed for ${input.name}: ${err}`);
			ToastManager.add({
				type: "error",
				message: m["workers.errors.assimp"](),
			});
			throw err;
		} finally {
			cancellation.abort();
			this.workerCancellation.delete(worker);
			this.clearTrackedConversion(input);
			this.clearCancel(input);
			this.activeConversions.delete(input.id);
			worker.terminate();
		}
	}

	public async cancel(input: VertFile): Promise<void> {
		await super.cancel(input);

		const worker = this.activeConversions.get(input.id);
		if (!worker) return;

		this.workerCancellation.get(worker)?.abort();
		worker.terminate();
		this.activeConversions.delete(input.id);
	}
}
