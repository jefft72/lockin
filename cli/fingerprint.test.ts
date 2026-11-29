import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fingerprint } from "./fingerprint.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "lockin-fingerprint-"));
	mkdirSync(join(root, "dist", "assets"), { recursive: true });
	mkdirSync(join(root, "build"));
	writeFileSync(join(root, "dist", "index.html"), "<!doctype html>");
	writeFileSync(join(root, "dist", "assets", "app.js"), "console.log(1)");
	writeFileSync(join(root, "build", "study.js"), "run()");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("fingerprint", () => {
	const all = ["dist", "build", "native"];

	it("is stable for the same files", () => {
		expect(fingerprint(root, all)).toMatch(/^[0-9a-f]{16}$/);
		expect(fingerprint(root, all)).toBe(fingerprint(root, all));
	});

	it("changes when any file's contents change", () => {
		const before = fingerprint(root, all);
		writeFileSync(join(root, "build", "study.js"), "run(2)");
		expect(fingerprint(root, all)).not.toBe(before);
	});

	it("changes when a file is renamed or added", () => {
		const before = fingerprint(root, all);
		renameSync(join(root, "dist", "assets", "app.js"), join(root, "dist", "assets", "app2.js"));
		const renamed = fingerprint(root, all);
		expect(renamed).not.toBe(before);
		mkdirSync(join(root, "native"));
		writeFileSync(join(root, "native", "notch"), "binary");
		expect(fingerprint(root, all)).not.toBe(renamed);
	});

	it("only covers the directories asked for", () => {
		const before = fingerprint(root, ["dist"]);
		writeFileSync(join(root, "build", "study.js"), "run(2)");
		expect(fingerprint(root, ["dist"])).toBe(before);
	});
});
