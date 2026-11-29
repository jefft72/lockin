import { describe, expect, it } from "vitest";
import { clampGoal, defaultPrefs, MAX_GOAL, MIN_GOAL, parsePrefs } from "./prefs.ts";
import { MINUTE } from "./timer.ts";

describe("parsePrefs", () => {
	it("falls back to the defaults for anything that is not preferences", () => {
		for (const value of [null, undefined, "sound", 7, []]) {
			expect(parsePrefs(value)).toEqual(defaultPrefs);
		}
	});

	it("keeps what an older version saved and defaults the rest", () => {
		expect(parsePrefs({ sound: false })).toEqual({ ...defaultPrefs, sound: false });
	});

	it("round-trips through JSON", () => {
		const prefs = { sound: false, goalMs: 150 * MINUTE, pauseMusic: false, pauseWhenAway: false };
		expect(parsePrefs(JSON.parse(JSON.stringify(prefs)))).toEqual(prefs);
	});

	it("defaults each malformed setting on its own", () => {
		const parsed = parsePrefs({
			sound: "yes",
			goalMs: "lots",
			pauseMusic: false,
			pauseWhenAway: 0,
		});
		expect(parsed).toEqual({ ...defaultPrefs, pauseMusic: false });
	});

	it("keeps a stored goal within bounds", () => {
		expect(parsePrefs({ goalMs: 0 }).goalMs).toBe(MIN_GOAL);
		expect(parsePrefs({ goalMs: 1e12 }).goalMs).toBe(MAX_GOAL);
	});
});

describe("clampGoal", () => {
	it("moves in half hours between half an hour and sixteen", () => {
		expect(clampGoal(5 * 60 * MINUTE + 30 * MINUTE)).toBe(330 * MINUTE);
		expect(clampGoal(44 * MINUTE)).toBe(30 * MINUTE);
		expect(clampGoal(46 * MINUTE)).toBe(60 * MINUTE);
		expect(clampGoal(-5)).toBe(MIN_GOAL);
		expect(clampGoal(99 * 60 * MINUTE)).toBe(MAX_GOAL);
	});
});
