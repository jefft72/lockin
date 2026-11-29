import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";

/** The command that opens a URL in a browser on this machine. */
export function opener(
	platform: string = process.platform,
	env: NodeJS.ProcessEnv = process.env,
): readonly [string, ...string[]] {
	// The long-standing convention for choosing a browser from the terminal.
	if (env.BROWSER) return [env.BROWSER];
	if (platform === "darwin") return ["open"];
	if (platform === "win32") return ["cmd", "/c", "start", ""];
	return ["xdg-open"];
}

/**
 * Starts a program that outlives this one. Resolves once it has been
 * launched, or false if it could not be. It does not wait for the program to
 * finish: some stay alive for as long as the thing they opened does.
 */
export function launch(
	command: readonly [string, ...string[]],
	logFile?: string,
): Promise<boolean> {
	const [file, ...args] = command;
	return new Promise((resolve) => {
		const log = logFile === undefined ? undefined : openSync(logFile, "w");
		const output = log ?? "ignore";
		const child = spawn(file, args, { stdio: ["ignore", output, output], detached: true });
		if (log !== undefined) closeSync(log);
		child.once("error", () => resolve(false));
		child.once("spawn", () => {
			// Only now is it safe to stop holding this process open for it.
			child.unref();
			resolve(true);
		});
	});
}

/** Opens a URL in the browser. Resolves false if no browser could be launched. */
export function openBrowser(url: string, command = opener()): Promise<boolean> {
	return launch([...command, url]);
}
