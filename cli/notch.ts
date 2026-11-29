import { existsSync } from "node:fs";
import { join } from "node:path";
import { launch } from "./open.ts";

/**
 * The notch app's executable inside this install, or null where there is
 * none: off macOS, or on a Mac that had no Swift toolchain to build it with.
 */
export function notchApp(root: string, platform: string = process.platform): string | null {
	if (platform !== "darwin") return null;
	const binary = join(root, "native", "LockinNotch.app", "Contents", "MacOS", "LockinNotch");
	return existsSync(binary) ? binary : null;
}

/**
 * Starts the notch app following the server on `port`. It needs no stopping:
 * it quits by itself when that server goes away, and a newer copy replaces an
 * older one, so starting it twice is harmless.
 */
export function launchNotch(binary: string, port: number, logFile: string): Promise<boolean> {
	return launch([binary, "--port", String(port)], logFile);
}
