import { execFile } from "node:child_process";
import { type Command, type NowPlaying, parseNowPlaying } from "../src/core/now-playing.ts";

/**
 * Talks to the Spotify desktop app through macOS scripting. No API keys, no
 * OAuth, no Premium: if Spotify is open on this Mac, this can see it.
 *
 * The scripts are JavaScript for Automation rather than AppleScript because
 * JXA can ask whether an app is running without launching it, and returns
 * JSON, which survives any track title.
 */

/** Runs a JXA script and resolves with what it printed. */
export type ScriptRunner = (script: string) => Promise<string>;

const SCRIPT_TIMEOUT_MS = 4000;

export const osascript: ScriptRunner = (script) =>
	new Promise((resolve, reject) => {
		execFile(
			"osascript",
			["-l", "JavaScript", "-e", script],
			{ timeout: SCRIPT_TIMEOUT_MS },
			(error, stdout) => (error ? reject(error) : resolve(stdout)),
		);
	});

const READ = `(() => {
	const app = Application("Spotify");
	if (!app.running()) return JSON.stringify({ state: "closed" });
	const state = app.playerState();
	if (state !== "playing" && state !== "paused") return JSON.stringify({ state: "stopped" });
	const track = app.currentTrack;
	// Local files and podcasts may have no cover to offer.
	let artworkUrl = null;
	try {
		artworkUrl = track.artworkUrl();
	} catch (error) {}
	return JSON.stringify({
		state,
		track: {
			id: track.id(),
			name: track.name(),
			artist: track.artist(),
			album: track.album(),
			durationMs: track.duration(),
			positionMs: Math.round(app.playerPosition() * 1000),
			artworkUrl,
		},
	});
})()`;

const ACTIONS: Record<Command, string> = {
	playpause: "playpause",
	next: "nextTrack",
	previous: "previousTrack",
};

// Never launches Spotify: a command sent while it is closed does nothing.
const command = (action: string) => `(() => {
	const app = Application("Spotify");
	if (app.running()) app.${action}();
})()`;

// These two are for the server's own use, not for the page. They say what
// state to end in rather than "toggle", so they are safe to repeat, and like
// every other script here they never launch Spotify.
const PAUSE_IF_PLAYING = `(() => {
	const app = Application("Spotify");
	if (!app.running() || app.playerState() !== "playing") return "left";
	app.pause();
	return "paused";
})()`;

const RESUME_IF_PAUSED = `(() => {
	const app = Application("Spotify");
	if (app.running() && app.playerState() === "paused") app.play();
})()`;

export interface SpotifyBridge {
	nowPlaying(): Promise<NowPlaying>;
	send(command: Command): Promise<void>;
	/** Pauses the music if it is playing. Resolves true only if this call is what paused it. */
	pauseIfPlaying(): Promise<boolean>;
	/** Carries on with a paused track. Does nothing if nothing is loaded. */
	resume(): Promise<void>;
}

export function spotifyBridge(
	run: ScriptRunner = osascript,
	platform: string = process.platform,
	cacheMs = 1000,
): SpotifyBridge {
	const supported = platform === "darwin";
	let cached: { at: number; value: Promise<NowPlaying> } | undefined;

	const read = async (): Promise<NowPlaying> => {
		try {
			return parseNowPlaying(JSON.parse(await run(READ))) ?? { state: "stopped" };
		} catch {
			// Spotify is mid-launch, has no track loaded, or automation was
			// denied. Nothing is playing as far as anyone can tell.
			return { state: "stopped" };
		}
	};

	return {
		nowPlaying() {
			if (!supported) return Promise.resolve({ state: "unsupported" });
			// Several tabs poll at once: let them share one trip to Spotify.
			const now = Date.now();
			if (!cached || now - cached.at >= cacheMs) cached = { at: now, value: read() };
			return cached.value;
		},
		async send(name) {
			if (!supported) return;
			cached = undefined;
			await run(command(ACTIONS[name])).catch(() => {});
			cached = undefined;
		},
		async pauseIfPlaying() {
			if (!supported) return false;
			cached = undefined;
			const outcome = await run(PAUSE_IF_PLAYING).catch(() => "");
			cached = undefined;
			return outcome.trim() === "paused";
		},
		async resume() {
			if (!supported) return;
			cached = undefined;
			await run(RESUME_IF_PAUSED).catch(() => {});
			cached = undefined;
		},
	};
}
