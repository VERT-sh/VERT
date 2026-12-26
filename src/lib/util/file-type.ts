// formats that may be misidentified as generic container (e.g. xml-based formats like fb2, opml, jats, etc.)
export const FILE_TYPE_FORCE_KEEP: Record<string, string> = {
	// original: expected
	mpo: "mpo",
	fb2: "fb2",
	opml: "opml",
	jats: "jats",
	kar: "kar",
	rmi: "rmi",
	m4b: "m4b",
	aifc: "aifc",
	aiff: "aiff",
	svg: "svg",
	svgz: "svgz",
};

export const FILE_TYPE_ALIASES: Record<string, string> = {
	// original: alias
	jpg: "jpeg",
	jfif: "jpeg",
	jpe: "jpeg",
	tif: "tiff",
	ogx: "ogv",
	wmv: "asf",
	wma: "asf",
	mpg: "mpeg",
	mpe: "mpeg",
	mpv: "mpeg",
	midi: "mid",
	aif: "aiff",
};
