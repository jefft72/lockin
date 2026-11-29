import type { Prefs } from "./prefs.ts";
import type { Summary } from "./stats.ts";
import {
	armedMs,
	isPhase,
	type Phase,
	stretchEnds,
	type TimerEvent,
	type TimerState,
} from "./timer.ts";

/**
 * The timer as something outside the page needs to see it: enough to draw a
 * clock and a progress bar, and nothing that has to be recomputed to stay
 * true. A running clock is a deadline, so one status stays correct until the
 * timer is next touched, however long that is and whether or not the page is
 * still open.
 */
export interface Status {
	readonly phase: Phase;
	/** Length of the current run, or of the one that would start now. */
	readonly totalMs: number;
	readonly clock: StatusClock;
	/** Where each stretch of the run ends, as elapsed time. Empty for breaks. */
	readonly stretchEnds: readonly number[];
	readonly todayMs: number;
	readonly todaySessions: number;
	readonly streakDays: number;
	/** Focus time aimed for today. 0 when there is no goal. */
	readonly goalMs: number;
	/** The server should pause the music whenever a session stops. */
	readonly pauseMusic: boolean;
	/** The notch app should pause a session when the Mac sleeps or locks. */
	readonly pauseWhenAway: boolean;
}

/** The preferences that anything outside the page acts on. */
export type SharedPrefs = Pick<Prefs, "goalMs" | "pauseMusic" | "pauseWhenAway">;

export type StatusClock =
	| { readonly kind: "idle" }
	| { readonly kind: "running"; readonly deadline: number }
	| { readonly kind: "paused"; readonly remainingMs: number };

export function statusOf(state: TimerState, summary: Summary, prefs: SharedPrefs): Status {
	const { phase, run } = state;
	const totalMs = run?.totalMs ?? armedMs(state);
	return {
		phase,
		totalMs,
		clock: run?.clock ?? { kind: "idle" },
		stretchEnds: stretchEnds(phase, totalMs),
		todayMs: summary.todayMs,
		todaySessions: summary.todaySessions,
		streakDays: summary.streakDays,
		goalMs: prefs.goalMs,
		pauseMusic: prefs.pauseMusic,
		pauseWhenAway: prefs.pauseWhenAway,
	};
}

/** Where the server keeps the latest status, and streams it from `/events`. */
export const SESSION_PATH = "/api/session";

/** The timer events something outside the page may ask for. Neither can lose work. */
export const REMOTE_COMMANDS = ["start", "pause"] as const;
export type RemoteCommand = (typeof REMOTE_COMMANDS)[number];
export type RemoteEvent = Extract<TimerEvent, { type: RemoteCommand }>;

/** One line of the event stream. */
export type SessionMessage =
	/** `rev` rises with every change. `pages` is how many open pages could act on a command. */
	| {
			readonly type: "status";
			readonly rev: number;
			readonly pages: number;
			readonly status: Status | null;
	  }
	| { readonly type: "command"; readonly event: RemoteEvent }
	/** The server is shutting down on purpose. */
	| { readonly type: "bye" };

const isCount = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

function parseClock(value: unknown, totalMs: number): StatusClock | null {
	if (typeof value !== "object" || value === null) return null;
	const { kind, deadline, remainingMs } = value as Record<string, unknown>;
	if (kind === "idle") return { kind };
	if (kind === "running" && isCount(deadline)) return { kind, deadline };
	if (kind === "paused" && isCount(remainingMs) && remainingMs <= totalMs) {
		return { kind, remainingMs };
	}
	return null;
}

/** Validates a status from untrusted JSON, or null if it is not one. */
export function parseStatus(value: unknown): Status | null {
	if (typeof value !== "object" || value === null) return null;
	const v = value as Record<string, unknown>;
	if (!isPhase(v.phase) || !isCount(v.totalMs) || v.totalMs === 0) return null;
	const clock = parseClock(v.clock, v.totalMs);
	if (!clock) return null;
	const ends = v.stretchEnds;
	if (!Array.isArray(ends) || ends.length > 16 || !ends.every(isCount)) return null;
	// Stretches run one after another and stay inside the run.
	if (ends.some((end, i) => end > (v.totalMs as number) || end <= (ends[i - 1] ?? 0))) return null;
	if (!isCount(v.todayMs) || !isCount(v.todaySessions) || !isCount(v.streakDays)) return null;
	// A page still running an older version does not send these. It gets
	// nothing done on its behalf rather than being refused.
	const goalMs = v.goalMs ?? 0;
	const pauseMusic = v.pauseMusic ?? false;
	const pauseWhenAway = v.pauseWhenAway ?? false;
	if (!isCount(goalMs) || typeof pauseMusic !== "boolean" || typeof pauseWhenAway !== "boolean") {
		return null;
	}
	return {
		phase: v.phase,
		totalMs: v.totalMs,
		clock,
		stretchEnds: ends,
		todayMs: v.todayMs,
		todaySessions: v.todaySessions,
		streakDays: v.streakDays,
		goalMs,
		pauseMusic,
		pauseWhenAway,
	};
}

/** Validates a relayed command from untrusted JSON, or null if it is not one. */
export function parseRemoteEvent(value: unknown): RemoteEvent | null {
	if (typeof value !== "object" || value === null) return null;
	const { type, now, id } = value as Record<string, unknown>;
	if (!isCount(now)) return null;
	if (type === "pause") return { type, now };
	if (type === "start" && typeof id === "string" && id !== "") return { type, now, id };
	return null;
}
