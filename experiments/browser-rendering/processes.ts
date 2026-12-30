import { readdirSync, readFileSync } from "node:fs";

/** Every process below one, except the stand-in that only sleeps
 * and children that have ended. */
export function descendants(root: number) {
	const parents = new Map<number, number>();
	for (const name of readdirSync("/proc").filter((n) => /^\d+$/.test(n)))
		try {
			const status = readFileSync(`/proc/${name}/status`, "utf8");
			if (!/^Name:\tsleep$|^State:\tZ/m.test(status))
				parents.set(Number(name), Number(/^PPid:\t(\d+)/m.exec(status)?.[1]));
		} catch {}
	const found = [root];
	for (const pid of found)
		for (const [child, parent] of parents)
			if (parent === pid) found.push(child);
	return found.slice(1);
}
