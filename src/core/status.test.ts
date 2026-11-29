import { describe, expect, it } from "vitest";
import { defaultPrefs } from "./prefs.ts";
import { summarize } from "./stats.ts";
import { parseRemoteEvent, parseStatus, type Status, statusOf } from "./status.ts";
import { initialState, MINUTE, reduce, STOPWATCH_CAP, type TimerState } from "./timer.ts";

const T0 = 1_800_000_000_000;
const empty = summarize([], T0);

const play = (state: TimerState, ...events: Parameters<typeof reduce>[1][]) =>
	events.reduce((current, event) => reduce(current, event)[0], state);

describe("statusOf", () => {
	it("describes an armed timer", () => {
		expect(statusOf(initialState, empty, defaultPrefs)).toEqual({
			phase: "focus",
			totalMs: 25 * MINUTE,
			clock: { kind: "idle" },
			stretchEnds: [6.25 * MINUTE, 12.5 * MINUTE, 18.75 * MINUTE, 25 * MINUTE],
			todayMs: 0,
			todaySessions: 0,
			streakDays: 0,
			goalMs: 5 * 60 * MINUTE,
			pauseMusic: true,
			pauseWhenAway: true,
		} satisfies Status);
	});

	it("carries a running clock as its deadline, and a paused one as time left", () => {
		const running = play(initialState, { type: "start", now: T0, id: "a" });
		expect(statusOf(running, empty, defaultPrefs).clock).toEqual({
			kind: "running",
			deadline: T0 + 25 * MINUTE,
		});
		const paused = play(running, { type: "pause", now: T0 + 10 * MINUTE });
		expect(statusOf(paused, empty, defaultPrefs).clock).toEqual({
			kind: "paused",
			remainingMs: 15 * MINUTE,
		});
	});

	it("gives breaks no stretches and the stopwatch its marks", () => {
		const onBreak = play(initialState, { type: "selectPhase", phase: "break" });
		expect(statusOf(onBreak, empty, defaultPrefs)).toMatchObject({
			totalMs: 5 * MINUTE,
			stretchEnds: [],
		});
		const stopwatch = play(initialState, { type: "selectPhase", phase: "stopwatch" });
		expect(statusOf(stopwatch, empty, defaultPrefs)).toMatchObject({
			totalMs: STOPWATCH_CAP,
			stretchEnds: [25 * MINUTE, 50 * MINUTE, 90 * MINUTE, STOPWATCH_CAP],
		});
	});

	it("reports the length of the run in progress, not the one armed since", () => {
		const running = play(initialState, { type: "start", now: T0, id: "a" });
		const edited = { ...running, durations: { ...running.durations, focus: 50 * MINUTE } };
		expect(statusOf(edited, empty, defaultPrefs).totalMs).toBe(25 * MINUTE);
	});

	it("includes today's bank", () => {
		const summary = { ...empty, todayMs: 100 * MINUTE, todaySessions: 3, streakDays: 7 };
		expect(statusOf(initialState, summary, defaultPrefs)).toMatchObject({
			todayMs: 100 * MINUTE,
			todaySessions: 3,
			streakDays: 7,
		});
	});
});

describe("parseStatus", () => {
	const running = play(initialState, { type: "start", now: T0, id: "a" });
	const paused = play(running, { type: "pause", now: T0 + MINUTE });
	const stopwatch = play(initialState, { type: "selectPhase", phase: "stopwatch" });

	it("round-trips every shape of status through JSON", () => {
		for (const state of [initialState, running, paused, stopwatch]) {
			const status = statusOf(state, empty, defaultPrefs);
			expect(parseStatus(JSON.parse(JSON.stringify(status)))).toEqual(status);
		}
	});

	it("takes a status from an older page as asking for nothing extra", () => {
		const {
			goalMs: _goal,
			pauseMusic: _music,
			pauseWhenAway: _away,
			...older
		} = statusOf(running, empty, defaultPrefs);
		expect(parseStatus(older)).toEqual({
			...older,
			goalMs: 0,
			pauseMusic: false,
			pauseWhenAway: false,
		});
	});

	it("rejects anything malformed", () => {
		const good = statusOf(running, empty, defaultPrefs);
		const bad: unknown[] = [
			null,
			"focus",
			{},
			{ ...good, phase: "nap" },
			{ ...good, totalMs: 0 },
			{ ...good, totalMs: Number.POSITIVE_INFINITY },
			{ ...good, clock: { kind: "running" } },
			{ ...good, clock: { kind: "paused", remainingMs: 26 * MINUTE } },
			{ ...good, stretchEnds: "all of them" },
			{ ...good, stretchEnds: [10 * MINUTE, 5 * MINUTE] },
			{ ...good, stretchEnds: [26 * MINUTE] },
			{ ...good, stretchEnds: Array(17).fill(1) },
			{ ...good, todayMs: -1 },
			{ ...good, streakDays: "7" },
			{ ...good, goalMs: -1 },
			{ ...good, pauseMusic: "yes" },
			{ ...good, pauseWhenAway: 1 },
		];
		for (const value of bad) expect(parseStatus(value), JSON.stringify(value)).toBeNull();
	});
});

describe("parseRemoteEvent", () => {
	it("accepts start and pause", () => {
		expect(parseRemoteEvent({ type: "start", now: T0, id: "a" })).toEqual({
			type: "start",
			now: T0,
			id: "a",
		});
		expect(parseRemoteEvent({ type: "pause", now: T0, extra: 1 })).toEqual({
			type: "pause",
			now: T0,
		});
	});

	it("refuses every event that could throw work away or bank it", () => {
		const bad: unknown[] = [
			null,
			{ type: "reset" },
			{ type: "bank", now: T0 },
			{ type: "setDuration", ms: MINUTE },
			{ type: "start", now: T0 },
			{ type: "start", now: T0, id: "" },
			{ type: "pause" },
			{ type: "pause", now: "soon" },
		];
		for (const value of bad) expect(parseRemoteEvent(value), JSON.stringify(value)).toBeNull();
	});
});
