import { MINUTE } from "./timer.ts";

const HOUR = 60 * MINUTE;

/** How the app is set up. Kept in the browser, apart from the timer and the bank. */
export interface Prefs {
	readonly sound: boolean;
	/** Focus time to aim for each day. */
	readonly goalMs: number;
	/** Pause the music when a session stops, and carry on when it resumes. */
	readonly pauseMusic: boolean;
	/** Pause a session when the Mac sleeps or locks, and carry on when it is back. */
	readonly pauseWhenAway: boolean;
}

export const defaultPrefs: Prefs = {
	sound: true,
	goalMs: 5 * HOUR,
	pauseMusic: true,
	pauseWhenAway: true,
};

export const GOAL_STEP = 30 * MINUTE;
export const MIN_GOAL = 30 * MINUTE;
export const MAX_GOAL = 16 * HOUR;

export function clampGoal(ms: number): number {
	const stepped = Math.round(ms / GOAL_STEP) * GOAL_STEP;
	return Math.min(MAX_GOAL, Math.max(MIN_GOAL, stepped));
}

/**
 * Reads stored preferences. Anything missing or malformed falls back to its
 * default one setting at a time, so preferences saved by an older version
 * keep what they had and pick up defaults for everything added since.
 */
export function parsePrefs(value: unknown): Prefs {
	if (typeof value !== "object" || value === null) return defaultPrefs;
	const v = value as Record<string, unknown>;
	const flag = (name: "sound" | "pauseMusic" | "pauseWhenAway") =>
		typeof v[name] === "boolean" ? (v[name] as boolean) : defaultPrefs[name];
	const goal = v.goalMs;
	return {
		sound: flag("sound"),
		goalMs:
			typeof goal === "number" && Number.isFinite(goal) ? clampGoal(goal) : defaultPrefs.goalMs,
		pauseMusic: flag("pauseMusic"),
		pauseWhenAway: flag("pauseWhenAway"),
	};
}
