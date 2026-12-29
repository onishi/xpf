export type Row = {
	id: number;
	parent: number;
	tag: string;
	token: string;
	label: string;
	href: boolean;
	src: boolean;
	hit: boolean;
};
export type Outline = { rows: Row[]; total: number; truncated: boolean };

export function candidate(
	rows: Row[],
	row: Row,
	field: string,
	xpath: boolean,
) {
	const attr = field === "link" ? "href" : field === "image" ? "src" : "";
	if (attr) xpath = true;
	function part(r: Row) {
		const tag = /^[a-z][a-z0-9-]*$/.test(r.tag) ? r.tag : "*";
		const c = r.token;
		return (
			tag +
			(!c
				? ""
				: xpath
					? `[contains(concat(' ',normalize-space(@class),' '),' ${c} ')]`
					: `.${c}`)
		);
	}
	let path = part(row);
	if (!field) {
		const parent = rows.find((r) => r.id === row.parent);
		if (parent) path = part(parent) + (xpath ? "/" : " > ") + path;
	}
	return (xpath ? "//" : "") + path + (attr ? `/@${attr}` : "");
}
