import type { SpotifyBridge } from "../bridge/spotify.ts";
import type { Status } from "../src/core/status.ts";
import { isWork } from "../src/core/timer.ts";
import type { SessionHub } from "./session.ts";

/**
 * Makes the music keep step with the work. When a focus or stopwatch session
 * stops being under way (it ends, is paused or is banked), playing music is
 * paused. When one gets going again, music is resumed, but only if stopping it
 * was this follower's doing: it never starts music someone chose to stop, and
 * never touches music that was not playing.
 *
 * It lives in the server rather than the page so that it works from the
 * status alone. A session's end is its deadline passing, which happens on
 * time whether or not any tab is open to notice.
 *
 * Returns a function that stops following.
 */
export function followMusic(
	hub: Pick<SessionHub, "status" | "watch">,
	bridge: Pick<SpotifyBridge, "pauseIfPlaying" | "resume">,
	now: () => number = Date.now,
): () => void {
	let working = false;
	let pausedByUs = false;
	let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
	// One at a time and in order: a resume must not overtake the pause before it.
	let queue: Promise<void> = Promise.resolve();

	function evaluate(status: Status | null): void {
		clearTimeout(deadlineTimer);
		const running = status !== null && isWork(status.phase) && status.clock.kind === "running";
		const leftMs = running && status.clock.kind === "running" ? status.clock.deadline - now() : 0;
		const next = leftMs > 0;
		if (next) {
			// Nobody announces a deadline passing, so look again when it does.
			deadlineTimer = setTimeout(() => evaluate(hub.status), leftMs);
			deadlineTimer.unref();
		}
		if (next === working) return;
		working = next;

		if (!status?.pauseMusic) {
			// Switched off. Whatever was paused earlier is the user's to restart.
			pausedByUs = false;
			return;
		}
		queue = queue.then(async () => {
			if (!next) pausedByUs = (await bridge.pauseIfPlaying()) || pausedByUs;
			else if (pausedByUs) {
				pausedByUs = false;
				await bridge.resume();
			}
		});
	}

	// Whatever is under way when following starts is taken as given.
	const first = hub.status;
	working =
		first !== null &&
		isWork(first.phase) &&
		first.clock.kind === "running" &&
		first.clock.deadline > now();
	evaluate(first);

	const stop = hub.watch(evaluate);
	return () => {
		stop();
		clearTimeout(deadlineTimer);
	};
}
