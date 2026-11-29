import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * A short hash of everything in the given directories under `root`: every
 * file's path and contents. It identifies an installed copy of the app, so a
 * server left running by an older copy can be told apart and replaced.
 * Directories that do not exist are skipped: not every install has them all.
 */
export function fingerprint(root: string, directories: readonly string[]): string {
	const hash = createHash("sha256");
	for (const directory of directories) {
		const base = join(root, directory);
		if (!existsSync(base)) continue;
		const files = readdirSync(base, { recursive: true, withFileTypes: true })
			.filter((entry) => entry.isFile())
			.map((entry) => join(entry.parentPath, entry.name))
			.sort();
		for (const file of files) {
			const body = readFileSync(file);
			const name = relative(root, file).split(sep).join("/");
			// Length-prefixed, so no file's contents can pass for the next file's name.
			hash.update(`${name}\0${body.length}\0`).update(body);
		}
	}
	return hash.digest("hex").slice(0, 16);
}
