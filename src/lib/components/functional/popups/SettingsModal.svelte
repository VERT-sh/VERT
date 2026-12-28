<script lang="ts">
	/* eslint-disable @typescript-eslint/no-explicit-any */
	import { SearchIcon } from "@lucide/svelte";
	import Dropdown from "../Dropdown.svelte";
	import FancyInput from "../FancyInput.svelte";
	import Modal from "./Modal.svelte";
	import { m } from "#lib/paraglide/messages";
	import type { VertFile } from "#lib/types";
	import { effects, files } from "#lib/store/index.svelte";
	import { categoryByConverter } from "#lib/converters";
	import { canonicalCodecName } from "#lib/converters/codec-labels";
	import { log, error } from "#lib/util/logger.svelte";
	import type {
		ConversionSettings,
		SettingCategories,
		SettingDefinition,
	} from "#lib/types/conversion-settings";
	import clsx from "clsx";
	import { animateHeight, duration, fade } from "#lib/util/animation";
	import { quintOut } from "svelte/easing";

	type Props = {
		file: VertFile | undefined;
		onclose?: () => void;
	};

	let { file, onclose }: Props = $props();
	const allFilesValue = "all-files";
	let selectedFileId = $derived<string>(file?.id ?? allFilesValue);
	let targetFile = $derived(
		selectedFileId === allFilesValue
			? files.files[0]
			: files.files.find((f) => f.id === selectedFileId),
	);

	$effect(() => {
		if (file) selectedFileId = file.id;
		else selectedFileId = allFilesValue;
	});

	const fileOptions = $derived([
		{
			value: allFilesValue,
			label: m["convert.settings.all_files"](),
		},
		...files.files.map((f: VertFile) => ({
			value: f.id,
			label: f.name,
		})),
	]);

	const getAvailableConverters = (vertFile: VertFile) => {
		const availableConverters = vertFile.converters.filter(
			(converter) => !vertFile.unavailableConverters[converter.name],
		);

		// image sequences can be converted locally (local ffmpeg) or on the server (vertd)
		if (vertFile.sequenceKind)
			return availableConverters.filter(
				(converter) =>
					converter.name === "ffmpeg-video" ||
					converter.name === "vertd",
			);

		const supportedConverters = vertFile.findConverters(
			[vertFile.from, vertFile.to],
			vertFile.unavailableConverters,
		);

		return vertFile.isZip() ? availableConverters : supportedConverters;
	};

	const getValidConverter = (vertFile: VertFile, converterName?: string) => {
		const available = getAvailableConverters(vertFile);
		const name = converterName || vertFile.conversionSettings.converter;
		return available.find((c) => c.name === name) || available[0];
	};

	const shouldShowConverterTab = (vertFile: VertFile) => {
		const available = getAvailableConverters(vertFile);
		if (available.length > 1) return true;
		const [only] = available;
		return !!only && (only.getVariantOptions()?.length ?? 0) > 0;
	};

	const getFileType = (vertFile: VertFile) => {
		const converter = vertFile.converters.find(
			({ name, supportedFormats }) =>
				categoryByConverter[name] &&
				supportedFormats.some(
					(format) =>
						format.name === vertFile.from && format.isNative,
				),
		);

		return converter ? categoryByConverter[converter.name] : vertFile.from;
	};

	let settings = $state<ConversionSettings>({});
	let selectedTab = $state<string | null>(null);
	let loadedSettings = $state<{
		fileId: string | undefined;
		categories: SettingCategories;
	}>({ fileId: undefined, categories: {} });
	const settingsReady = $derived(
		!targetFile ||
			!!targetFile.sequenceKind ||
			loadedSettings.fileId === targetFile.id,
	);
	const availableCategories = $derived(
		settingsReady ? loadedSettings.categories : {},
	);

	// resolve a value against a setting's options, translating codec aliases (e.g. mediabunny's "avc" is vertd's "h264")
	const resolveSettingValue = (
		value: unknown,
		setting: SettingDefinition,
	) => {
		const options = setting.options ?? [];
		if (options.some((option) => option.value === value)) return value;

		const match = options.find(
			(option) =>
				canonicalCodecName(String(option.value)) ===
				canonicalCodecName(String(value)),
		);

		return match?.value ?? setting.default;
	};

	// drop/translate values that the given settings don't support
	const sanitizeSettings = (
		current: ConversionSettings,
		categories: SettingCategories,
	) => {
		const sanitized = { ...current };

		for (const setting of Object.values(categories).flat()) {
			if (
				setting.type !== "select" ||
				sanitized[setting.key] === undefined
			)
				continue;

			const resolved = resolveSettingValue(
				sanitized[setting.key],
				setting,
			);
			if (resolved === undefined) delete sanitized[setting.key];
			else sanitized[setting.key] = resolved;
		}

		return sanitized;
	};

	const settingTabs = $derived.by((): SettingCategories => {
		// sequences expose only Converter tab (ffmpeg/vertd)
		if (targetFile?.sequenceKind) return { Converter: [] };
		if (!settingsReady) return {};

		const categories = Object.fromEntries(
			Object.entries(availableCategories).filter(
				([, settings]) => settings.length > 0,
			),
		);

		return {
			...(targetFile && shouldShowConverterTab(targetFile)
				? { Converter: [] }
				: {}),
			...categories,
		};
	});

	const activeTab = $derived.by(() => {
		const tabs = Object.keys(settingTabs);
		if (selectedTab && tabs.includes(selectedTab)) return selectedTab;
		return tabs[0] ?? "";
	});

	const getTabLabel = (tab: string) => {
		const key = tab.toLowerCase();
		if (key === "converter") return m["convert.settings.tabs.converter"]();
		if (key === "general") return m["convert.settings.tabs.general"]();
		if (key === "video") return m["convert.settings.tabs.video"]();
		if (key === "audio") return m["convert.settings.tabs.audio"]();
		if (key === "image") return m["convert.settings.tabs.image"]();
		if (key === "model") return m["convert.settings.tabs.model"]();
		return tab;
	};

	$effect(() => {
		const currentFile = targetFile;
		const currentConverter = settings.converter;
		let cancelled = false;

		if (!currentFile || currentFile.sequenceKind) return;

		void currentFile
			.getAvailableSettings(currentFile, currentConverter)
			.then((categories) => {
				if (cancelled) return;

				loadedSettings = { fileId: currentFile.id, categories };
				const sanitized = sanitizeSettings(settings, categories);
				for (const key of Object.keys(settings)) {
					if (!(key in sanitized)) delete settings[key];
				}
				for (const [key, value] of Object.entries(sanitized)) {
					if (settings[key] !== value) settings[key] = value;
				}
			})
			.catch((cause: unknown) => {
				if (cancelled) return;
				// mark as loaded so the modal doesn't stay blank on failure
				loadedSettings = { fileId: currentFile.id, categories: {} };
				error(
					["settings", "modal"],
					`failed to load settings for ${currentFile.name}: ${cause}`,
				);
			});

		return () => {
			cancelled = true;
		};
	});

	const handleSettingChange = (key: string, value: any) => {
		settings[key] = value;
	};

	const applySettings = async (converterName: string) => {
		const referenceFile = targetFile;
		const targetFiles =
			selectedFileId === allFilesValue && referenceFile
				? files.files.filter((f) =>
						referenceFile.sequenceKind
							? f.sequenceKind === referenceFile.sequenceKind
							: getFileType(f) === getFileType(referenceFile),
					)
				: files.files.filter((f) => f.id === selectedFileId);
		if (targetFiles.length === 0) {
			error(
				["settings", "modal"],
				"no files available to apply settings to",
			);
			return;
		}

		for (const targetFile of targetFiles) {
			try {
				const converter = getValidConverter(
					targetFile,
					converterName || targetFile.conversionSettings.converter,
				);
				if (!converter) {
					error(
						["settings", "modal"],
						`no converter found for ${targetFile.name}, can't apply settings`,
					);
					continue;
				}

				void converter.init();

				if (targetFile.sequenceKind) {
					targetFile.conversionSettings = {
						...targetFile.conversionSettings,
						converter: converter.name,
					};
					log(
						["settings", "modal"],
						`set converter for sequence ${targetFile.name}: ${converter.name}`,
					);
					continue;
				}

				const categories =
					await converter.getAvailableSettings(targetFile);
				const supportedKeys = new Set(
					Object.values(categories)
						.flat()
						.map((setting) => setting.key),
				);
				const applicableSettings = Object.fromEntries(
					Object.entries(
						sanitizeSettings(settings, categories),
					).filter(([key]) => supportedKeys.has(key)),
				);
				const defaultSettings = Object.fromEntries(
					Object.values(categories)
						.flat()
						.map((setting) => [setting.key, setting.default]),
				);

				// apply defaults, then existing settings, then new settings on top
				targetFile.conversionSettings = {
					...defaultSettings,
					// existing settings may come from another converter (e.g. "avc")
					...sanitizeSettings(
						targetFile.conversionSettings,
						categories,
					),
					...applicableSettings,
					converter: converter.name,
				};
				log(
					["settings", "modal"],
					`applied settings for ${targetFile.name}: ${JSON.stringify(targetFile.conversionSettings, null, 2)}`,
				);
			} catch (e) {
				error(
					["settings", "modal"],
					`failed to apply settings for ${targetFile.name}: ${e}`,
				);
			}
		}
	};

	$effect(() => {
		if (!targetFile) return;
		if (settings.converter) return;

		settings.converter =
			targetFile.conversionSettings.converter ||
			getValidConverter(targetFile)?.name;
	});
</script>

<Modal
	icon={SearchIcon}
	title={m["convert.settings.title"]()}
	color="purple"
	badge={{
		text: m["convert.settings.badge.text"](),
		color: "accent-pink",
	}}
	buttons={[
		{
			text: m["convert.settings.cancel"](),
			action: () => onclose?.(),
		},
		{
			text: m["convert.settings.apply"](),
			action: async () => {
				await applySettings(settings.converter);
				onclose?.();
			},
			primary: true,
		},
	]}
	onclose={() => onclose?.()}
>
	<div class="flex max-h-[calc(100vh-225px)] flex-col gap-8 overflow-y-auto">
		{#if targetFile}
			{@const availableConverters = getAvailableConverters(targetFile)}
			{@const validConverter = getValidConverter(
				targetFile,
				settings.converter,
			)}
			<div class="w-full text-base">
				{m["convert.settings.description"]()}
				<Dropdown
					options={fileOptions}
					selected={selectedFileId}
					style="inline"
					onselect={(value) => {
						selectedFileId = value;
						settings = {};
					}}
				/>
				{#if selectedFileId !== allFilesValue}
					<p class="mt-1 text-xs text-muted">
						{m["convert.settings.file_id"]({
							id: targetFile.id ?? "N/A",
						})}
					</p>
				{:else}
					<p class="mt-1 text-xs text-muted">
						{m["convert.settings.file_id"]({ id: "N/A" })}
					</p>
				{/if}
			</div>

			{#if settingsReady && Object.keys(settingTabs).length > 0}
				<div class="flex items-center justify-between">
					{#each Object.keys(settingTabs) as tab (tab)}
						<button
							class={clsx(
								"hover:text-muted/20 flex-grow border-b-2 pb-2 text-lg capitalize",
								activeTab === tab
									? "border-b-accent text-accent"
									: "border-b-separator text-muted",
							)}
							onclick={() => (selectedTab = tab)}
						>
							{getTabLabel(tab)}
						</button>
					{/each}
				</div>
			{/if}

			<div use:animateHeight>
				{#key activeTab}
					<div
						class="pb-2"
						in:fade={{ duration, easing: quintOut }}
						out:fade={{ duration, easing: quintOut }}
					>
						{#if !settingsReady}
							<!-- tabs still loading-->
						{:else if activeTab === "Converter"}
							<div class="flex flex-col gap-2">
								{#each availableConverters as converter (converter.name)}
									{@const variantLabel =
										converter.getVariantLabel()}
									{@const variantOptions =
										converter.getVariantOptions()}
									{@const isSelected =
										converter.name === validConverter?.name}
									<button
										class={clsx(
											"w-full rounded-xl border-2 border-button p-3 text-left",
											isSelected &&
												"bg-accent-purple text-black",
											$effects && "transition",
										)}
										onclick={() => {
											settings.converter = converter.name;
										}}
									>
										{converter.name}{variantLabel
											? ` (${variantLabel})`
											: ""}
									</button>
									{#if isSelected && variantOptions}
										<div class="ml-3 flex flex-wrap gap-2">
											{#each variantOptions as option (option.value)}
												<button
													class={clsx(
														"rounded-lg border-2 border-button px-3 py-1.5 text-sm",
														converter.getVariantValue() ===
															option.value &&
															"bg-accent-purple text-black",
														$effects &&
															"transition",
													)}
													onclick={() =>
														converter.setVariant(
															option.value,
														)}
												>
													{option.label}
												</button>
											{/each}
										</div>
									{/if}
								{/each}
							</div>
						{:else if availableCategories[activeTab]?.length}
							<div class="grid grid-cols-2 gap-4">
								{#each availableCategories[activeTab] as setting (setting.key)}
									{@const fullWidth =
										setting.forceFullWidth ||
										setting.type === "boolean"}
									<div
										class={clsx(
											"flex min-w-0 gap-2",
											fullWidth && "col-span-2",
											setting.type === "boolean"
												? "flex-row justify-between"
												: "flex-col",
										)}
									>
										<p class="text-sm font-bold">
											{setting.label}
										</p>
										{#if setting.description}
											<p class="mt-1 text-xs text-muted">
												{setting.description}
											</p>
										{/if}
										{#if setting.type === "select"}
											<Dropdown
												options={setting.options?.map(
													(opt) =>
														typeof opt === "string"
															? {
																	value: opt,
																	label: opt,
																}
															: opt,
												) || []}
												selected={resolveSettingValue(
													settings[setting.key] ??
														targetFile
															.conversionSettings[
															setting.key
														] ??
														setting.default,
													setting,
												)}
												style="settings"
												onselect={(value) =>
													handleSettingChange(
														setting.key,
														value,
													)}
												disabled={setting.disabled}
											/>
										{:else if setting.type === "boolean"}
											<FancyInput
												type="checkbox"
												checked={settings[
													setting.key
												] ??
													targetFile
														.conversionSettings[
														setting.key
													] ??
													setting.default}
												onchange={(e: any) =>
													handleSettingChange(
														setting.key,
														e.currentTarget.checked,
													)}
												disabled={setting.disabled}
											/>
										{:else if setting.type === "range"}
											{@const rangeValue = (settings[
												setting.key
											] ??
												targetFile.conversionSettings[
													setting.key
												] ??
												setting.default ??
												setting.min ??
												0) as number}
											{@const rangeLabel =
												setting.options?.[rangeValue]
													?.label ?? rangeValue}
											<div
												class="mt-2 flex items-center gap-2"
											>
												<input
													type="range"
													min={setting.min}
													max={setting.max}
													step={setting.step}
													value={rangeValue}
													class="range-slider w-full"
													oninput={(e) =>
														handleSettingChange(
															setting.key,
															e.currentTarget
																.valueAsNumber,
														)}
													disabled={setting.disabled}
												/>
												<span
													class="w-full max-w-28 text-right text-sm"
													>{rangeLabel}</span
												>
											</div>
										{:else}
											<FancyInput
												type={setting.type}
												value={settings[setting.key] ??
													targetFile
														.conversionSettings[
														setting.key
													] ??
													setting.default}
												placeholder={setting.placeholder}
												oninput={(e: any) =>
													handleSettingChange(
														setting.key,
														e.currentTarget.value,
													)}
												disabled={setting.disabled}
											/>
										{/if}
									</div>
								{/each}
							</div>
						{:else}
							<p class="text-sm text-muted">
								{m["convert.settings.none"]()}
							</p>
						{/if}
					</div>
				{/key}
			</div>
		{/if}
	</div>
</Modal>
