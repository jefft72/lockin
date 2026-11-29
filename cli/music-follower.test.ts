import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPrefs } from "../src/core/prefs.ts";
import { summarize } from "../src/core/stats.ts";
import { type Status, statusOf } from "../src/core/status.ts";
import {
	initialState,
	MINUTE,
	reduce,
	type TimerEvent,
	type TimerState,
} from "../src/core/timer.ts";
import { followMusic } from "./music-follower.ts";
import type { SessionHub } from "./session.ts";

const T0 = 1_800_000_000_000;

/** A hub reduced to the two things the follower uses. */
function fakeHub() {
	let status: Status | null = null;
	const watchers = new Set<(status: Status) => void>();
	return {
		hub: {
			get status() {
				return status;
			},
			watch(listener: (status: Status) => void) {
				watchers.add(listener);
				return () => watchers.delete(listener);
			},
		} satisfies Pick<SessionHub, "status" | "watch">,
		publish(next: Status) {
			status = next;
			for (const watcher of watchers) watcher(next);
		},
	};
}

/** A Spotify that records what it is asked and can be playing or not. */
function fakeSpotify(playing = true) {
	const calls: string[] = [];
	return {
		calls,
		set playing(value: boolean) {
			playing = value;
		},
		bridge: {
			async pauseIfPlaying() {
				calls.push("pause");
				const did = playing;
				playing = false;
				return did;
			},
			async resume() {
				calls.push("resume");
				playing = true;
			},
		},
	};
}

const prefs = (pauseMusic: boolean) => ({ ...defaultPrefs, pauseMusic });
const play = (state: TimerState, ...events: TimerEvent[]) =>
	events.reduce((current, event) => reduce(current, event)[0], state);
const status = (state: TimerState, pauseMusic = true) =>
	statusOf(state, summarize([], T0), prefs(pauseMusic));

const focusing = play(initialState, { type: "start", now: T0, id: "a" });
const paused = play(focusing, { type: "pause", now: T0 + 5 * MINUTE });
const resumed = play(paused, { type: "start", now: T0 + 6 * MINUTE, id: "ignored" });
const onBreak = play(
	{ ...initialState, phase: "break" },
	{ type: "start", now: T0 + 26 * MINUTE, id: "b" },
);

beforeEach(() => {
	vi.useFakeTimers({ now: T0 });
});
afterEach(() => {
	vi.useRealTimers();
});

/** Lets queued bridge calls finish. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("followMusic", () => {
	it("pauses the music when a session is paused and resumes it with the session", async () => {
		const { hub, publish } = fakeHub();
		const spotify = fakeSpotify();
		followMusic(hub, spotify.bridge);
		publish(status(focusing));
		await settle();
		// Starting a session never starts music by itself.
		expect(spotify.calls).toEqual([]);

		vi.setSystemTime(T0 + 5 * MINUTE);
		publish(status(paused));
		await settle();
		expect(spotify.calls).toEqual(["pause"]);

		vi.setSystemTime(T0 + 6 * MINUTE);
		publish(status(resumed));
		await settle();
		expect(spotify.calls).toEqual(["pause", "resume"]);
	});

	it("pauses the music the moment a session's time runs out, with no page to say so", async () => {
		const { hub, publish } = fakeHub();
		const spotify = fakeSpotify();
		followMusic(hub, spotify.bridge);
		publish(status(focusing));
		await vi.advanceTimersByTimeAsync(25 * MINUTE - 1);
		expect(spotify.calls).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(spotify.calls).toEqual(["pause"]);
	});

	it("stays quiet through the break and resumes with the next session", async () => {
		const { hub, publish } = fakeHub();
		const spotify = fakeSpotify();
		followMusic(hub, spotify.bridge);
		publish(status(focusing));
		await vi.advanceTimersByTimeAsync(25 * MINUTE);
		publish(status({ ...initialState, phase: "break" }));
		await vi.advanceTimersByTimeAsync(MINUTE);
		publish(status(onBreak));
		await vi.advanceTimersByTimeAsync(5 * MINUTE);
		expect(spotify.calls).toEqual(["pause"]);

		const next = play(initialState, { type: "start", now: Date.now(), id: "c" });
		publish(status(next));
		await settle();
		expect(spotify.calls).toEqual(["pause", "resume"]);
	});

	it("never resumes music it did not pause", async () => {
		const { hub, publish } = fakeHub();
		const spotify = fakeSpotify(false);
		followMusic(hub, spotify.bridge);
		publish(status(focusing));
		vi.setSystemTime(T0 + 5 * MINUTE);
		publish(status(paused));
		vi.setSystemTime(T0 + 6 * MINUTE);
		publish(status(resumed));
		await settle();
		// It asked, found nothing playing, and so left the music alone afterwards.
		expect(spotify.calls).toEqual(["pause"]);
	});

	it("does nothing when switched off", async () => {
		const { hub, publish } = fakeHub();
		const spotify = fakeSpotify();
		followMusic(hub, spotify.bridge);
		publish(status(focusing, false));
		vi.setSystemTime(T0 + 5 * MINUTE);
		publish(status(paused, false));
		vi.setSystemTime(T0 + 6 * MINUTE);
		publish(status(resumed, false));
		await vi.advanceTimersByTimeAsync(60 * MINUTE);
		expect(spotify.calls).toEqual([]);
	});

	it("does not resume music if it was switched off in the meantime", async () => {
		const { hub, publish } = fakeHub();
		const spotify = fakeSpotify();
		followMusic(hub, spotify.bridge);
		publish(status(focusing));
		vi.setSystemTime(T0 + 5 * MINUTE);
		publish(status(paused));
		await settle();
		publish(status(paused, false));
		vi.setSystemTime(T0 + 6 * MINUTE);
		publish(status(resumed, false));
		await settle();
		expect(spotify.calls).toEqual(["pause"]);
	});

	it("ignores changes that do not start or stop the work", async () => {
		const { hub, publish } = fakeHub();
		const spotify = fakeSpotify();
		followMusic(hub, spotify.bridge);
		publish(status(initialState));
		publish(status({ ...initialState, phase: "break" }));
		publish(status(onBreak));
		await vi.advanceTimersByTimeAsync(40 * MINUTE);
		expect(spotify.calls).toEqual([]);
	});

	it("takes a session already under way as given, then follows it", async () => {
		const { hub, publish } = fakeHub();
		publish(status(focusing));
		const spotify = fakeSpotify();
		followMusic(hub, spotify.bridge);
		await settle();
		expect(spotify.calls).toEqual([]);
		await vi.advanceTimersByTimeAsync(25 * MINUTE);
		expect(spotify.calls).toEqual(["pause"]);
	});

	it("stops following when told to", async () => {
		const { hub, publish } = fakeHub();
		const spotify = fakeSpotify();
		const stop = followMusic(hub, spotify.bridge);
		publish(status(focusing));
		stop();
		await vi.advanceTimersByTimeAsync(60 * MINUTE);
		expect(spotify.calls).toEqual([]);
	});
});
