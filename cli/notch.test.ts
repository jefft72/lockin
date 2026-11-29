import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { launchNotch, notchApp } from "./notch.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "lockin-notch-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function install(script: string): string {
	const dir = join(root, "native", "LockinNotch.app", "Contents", "MacOS");
	mkdirSync(dir, { recursive: true });
	const binary = join(dir, "LockinNotch");
	writeFileSync(binary, script, { mode: 0o755 });
	return binary;
}

describe("notchApp", () => {
	it("finds the app inside the install on a Mac", () => {
		const binary = install("#!/bin/sh\n");
		expect(notchApp(root, "darwin")).toBe(binary);
	});

	it("is absent where it was never built", () => {
		expect(notchApp(root, "darwin")).toBeNull();
	});

	it("is absent off macOS even if a bundle is lying around", () => {
		install("#!/bin/sh\n");
		expect(notchApp(root, "linux")).toBeNull();
	});
});

describe("launchNotch", () => {
	it("starts the app on the right port, logging to a file, without waiting for it", async () => {
		// A stand-in app that says what it was told, then stays open.
		const binary = install('#!/bin/sh\necho "following $2"\nsleep 5\n');
		const log = join(root, "notch.log");
		const before = Date.now();
		expect(await launchNotch(binary, 2525, log)).toBe(true);
		expect(Date.now() - before).toBeLessThan(2000);
		await expect.poll(() => readFileSync(log, "utf8")).toBe("following 2525\n");
	});

	it("reports an app that cannot be started", async () => {
		expect(await launchNotch(join(root, "missing"), 2525, join(root, "notch.log"))).toBe(false);
	});
});
