import { clockText, spanText } from "./core/format.ts";
import { audit, type Ledger, parseLedger } from "./core/ledger.ts";
import { newlyEarned } from "./core/rewards.ts";
import { dayKey, summarize } from "./core/stats.ts";
import { statusOf } from "./core/status.ts";
import {
	initialState,
	MINUTE,
	PHASES,
	type Phase,
	parseState,
	reading,
	reduce,
	type SessionRecord,
	STRETCHES,
	type TimerEffect,
	type TimerEvent,
	type TimerState,
} from "./core/timer.ts";
import { Chime } from "./platform/chime.ts";
import { type DepositResult, ledgerStore } from "./platform/ledger-store.ts";
import { watchNowPlaying } from "./platform/now-playing-client.ts";
import { linkSession } from "./platform/session-link.ts";
import { jsonStore } from "./platform/storage.ts";
import { startTicker } from "./platform/ticker.ts";
import { ScreenAwake } from "./platform/wakelock.ts";
import { BankView } from "./ui/bank.ts";
import { Board } from "./ui/board.ts";
import { button } from "./ui/dom.ts";
import { NowPlayingView } from "./ui/now-playing.ts";
import { Stage } from "./ui/stage.ts";

/** What the tab title calls each phase while it runs. */
const TITLES: Record<Phase, string> = {
	focus: "focus",
	break: "break",
	longBreak: "break",
	stopwatch: "stopwatch",
};

/** How long typed digits keep accumulating into one number of minutes. */
const TYPING_WINDOW_MS = 1500;

/** Time for a freshly banked block to fall and settle before any reward is shown. */
const BOARD_DELAY_MS = 1200;

interface Prefs {
	readonly sound: boolean;
}

function parsePrefs(value: unknown): Prefs | null {
	if (typeof value !== "object" || value === null) return null;
	const { sound } = value as Record<string, unknown>;
	return typeof sound === "boolean" ? { sound } : null;
}

/** Runs `task` now if the tab is showing, otherwise the next time it is. */
function whenVisible(task: () => void): void {
	if (!document.hidden) {
		task();
		return;
	}
	const onChange = () => {
		if (document.hidden) return;
		document.removeEventListener("visibilitychange", onChange);
		task();
	};
	document.addEventListener("visibilitychange", onChange);
}

function download(name: string, text: string): void {
	const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	URL.revokeObjectURL(url);
}

export function startApp(root: HTMLElement): void {
	const timerStore = jsonStore("lockin.timer.v1", parseState);
	let state: TimerState = timerStore.load() ?? initialState;

	const prefsStore = jsonStore("lockin.prefs.v1", parsePrefs);
	const chime = new Chime();
	chime.enabled = prefsStore.load()?.sound ?? true;
	// Sound is only allowed after a gesture, so take the first one on offer.
	// A run restored by a reload can then still chime when it ends.
	for (const gesture of ["pointerdown", "keydown"] as const) {
		addEventListener(gesture, () => chime.unlock(), { once: true, capture: true });
	}
	const awake = new ScreenAwake();
	const board = new Board();

	const stage = new Stage(state, Date.now(), {
		toggle: () => {
			const now = Date.now();
			if (state.run?.clock.kind === "running") dispatch({ type: "pause", now });
			else dispatch({ type: "start", now, id: crypto.randomUUID() });
		},
		reset: () => dispatch({ type: "reset" }),
		bank: () => dispatch({ type: "bank", now: Date.now() }),
		adjust: (deltaMs) => {
			const { phase } = state;
			// The stopwatch has no length to adjust.
			if (phase === "stopwatch") return;
			dispatch({ type: "setDuration", ms: state.durations[phase] + deltaMs });
		},
		setDuration: (ms) => dispatch({ type: "setDuration", ms }),
		selectPhase: (phase) => dispatch({ type: "selectPhase", phase }),
	});

	const soundButton = button("");
	const setSound = (on: boolean) => {
		chime.enabled = on;
		soundButton.textContent = on ? "sound on" : "sound off";
		soundButton.setAttribute("aria-pressed", String(on));
	};
	setSound(chime.enabled);
	soundButton.addEventListener("click", () => {
		setSound(!chime.enabled);
		prefsStore.save({ sound: chime.enabled });
	});

	const nowPlaying = new NowPlayingView((command) => music.send(command));
	const music = watchNowPlaying((sample, at) => nowPlaying.update(sample, at));
	stage.footer.append(nowPlaying.el, soundButton);

	const bankStore = ledgerStore();
	let ledger: Ledger = bankStore.read();
	let today = dayKey(Date.now());
	const bank = new BankView({
		exportLedger: () => {
			download(`lockin-ledger-${dayKey(Date.now())}.json`, JSON.stringify(ledger, null, "\t"));
		},
		importLedger: (file) => void importLedger(file),
	});

	// Lets the notch app follow along, and start or pause the timer from there.
	const link = linkSession((event) => dispatch(event));
	/** Tells the server where the timer and today's bank stand. */
	function publish(): void {
		link.publish(statusOf(state, summarize(ledger, Date.now())));
	}

	/** Redraws the bank and re-verifies the chain behind it. */
	function showLedger(next: Ledger, droppedId?: string): void {
		ledger = next;
		bank.render(ledger, Date.now(), droppedId);
		publish();
		void audit(next).then((result) => {
			// A newer ledger may have arrived while this one was being hashed.
			if (ledger === next) bank.setAudit(result, next.length);
		});
	}

	async function bankSession(session: SessionRecord): Promise<void> {
		let result: DepositResult;
		try {
			result = await bankStore.deposit(session);
		} catch {
			// Storage is full or blocked. Say so rather than lose the session quietly.
			bank.say(`could not bank ${spanText(session.focusMs)}: browser storage refused it`);
			return;
		}
		const { before, after } = result;
		showLedger(after, session.id);
		// If another tab banked this same session first, nothing is new here and
		// that tab does the celebrating.
		if (after === before) return;
		stage.announce(`banked ${spanText(session.focusMs)}`);
		const rewards = newlyEarned(before, after).map((reward) => reward.label);
		// Sessions usually end with this tab in the background. Hold the board
		// until someone is looking, then let the block land before it covers the screen.
		whenVisible(() => setTimeout(() => board.announce(rewards), BOARD_DELAY_MS));
	}

	async function importLedger(file: File): Promise<void> {
		let imported: Ledger | null = null;
		try {
			imported = parseLedger(JSON.parse(await file.text()));
		} catch {
			// Reported below along with every other unreadable file.
		}
		if (!imported) return bank.say("import refused: not a ledger file");
		const result = await audit(imported);
		if (!result.ok) return bank.say(`import refused: chain broken at #${result.brokenAt}`);
		// Importing a longer copy of the same chain is a plain restore. Anything
		// else throws banked sessions away, so it has to be said out loud.
		const extendsCurrent = ledger.every((entry, i) => imported[i]?.hash === entry.hash);
		if (!extendsCurrent) {
			const ok = confirm(
				`Replace the ${ledger.length} banked sessions here with the ${imported.length} in this file?`,
			);
			if (!ok) return;
		}
		bankStore.replace(imported);
		showLedger(imported);
		bank.say(`imported ${imported.length} ${imported.length === 1 ? "entry" : "entries"}`);
	}

	root.append(stage.el, bank.el, board.el);
	showLedger(ledger);
	bankStore.subscribe((next) => showLedger(next));

	function render(spin: boolean): void {
		const now = Date.now();
		stage.render(state, now, spin);
		const { seconds } = reading(state, now);
		document.title = state.run ? `${clockText(seconds)} ${TITLES[state.phase]}` : "lockin";
		awake.set(state.run?.clock.kind === "running");
		nowPlaying.tick(now);
		// The bank is drawn relative to today, so it turns over at midnight.
		if (dayKey(now) !== today) {
			today = dayKey(now);
			bank.render(ledger, now);
			publish();
		}
	}

	function handle(effect: TimerEffect): void {
		switch (effect.type) {
			case "checkpoint":
				chime.checkpoint();
				stage.markCheckpoint(effect.index);
				stage.announce(
					state.phase === "stopwatch"
						? `${spanText(effect.atMs)} in`
						: `checkpoint ${effect.index}/${STRETCHES - 1}`,
				);
				break;
			case "finished":
				chime.finish();
				stage.flash();
				if (effect.session) void bankSession(effect.session);
				else stage.announce("break over");
				break;
		}
	}

	function dispatch(event: TimerEvent): void {
		const [next, effects] = reduce(state, event);
		if (next !== state) {
			state = next;
			timerStore.save(state);
			publish();
		}
		// Ticks, starts and pauses move the clock one honest second at a time.
		// Every other change of the reading rolls the digits to their new value.
		const steady = event.type === "tick" || event.type === "start" || event.type === "pause";
		render(!steady || effects.some((effect) => effect.type === "finished"));
		for (const effect of effects) handle(effect);
	}

	const tick = () => dispatch({ type: "tick", now: Date.now() });
	startTicker(tick);
	document.addEventListener("visibilitychange", tick);
	timerStore.subscribe((other) => {
		// Another tab moved the timer: follow it rather than run a second one.
		state = other ?? initialState;
		render(true);
		publish();
	});

	// A mouse click should not leave focus parked on the button, or the next
	// press of space would repeat that click instead of starting the timer.
	// Keyboard focus (detail 0) is left alone so tabbing still works.
	addEventListener("click", (event) => {
		if (event.detail > 0 && event.target instanceof HTMLButtonElement) event.target.blur();
	});

	let typed = "";
	let typedAt = 0;
	addEventListener("keydown", (event) => {
		if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
		if (board.open) {
			// Any key clears the board, and only that: no stray start or reset.
			board.dismiss();
			event.preventDefault();
			return;
		}
		// A held key repeats. Only the arrows should: holding space must not
		// flicker the timer between running and paused.
		if (event.repeat && !event.key.startsWith("Arrow")) return;
		const target = event.target;
		if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
		const onButton = target instanceof HTMLButtonElement;
		const step = (event.shiftKey ? 5 : 1) * MINUTE;
		switch (event.key) {
			case " ":
			case "Enter":
				// A focused button already handles its own activation keys.
				if (onButton) return;
				stage.actions.toggle();
				break;
			case "ArrowUp":
				stage.actions.adjust(step);
				break;
			case "ArrowDown":
				stage.actions.adjust(-step);
				break;
			case "ArrowLeft":
			case "ArrowRight": {
				const shift = event.key === "ArrowRight" ? 1 : PHASES.length - 1;
				const phase = PHASES[(PHASES.indexOf(state.phase) + shift) % PHASES.length];
				if (phase) stage.actions.selectPhase(phase);
				break;
			}
			case "r":
				stage.actions.reset();
				break;
			case "b":
				stage.actions.bank();
				break;
			case "m":
				soundButton.click();
				break;
			default: {
				if (!/^\d$/.test(event.key) || state.run) return;
				const now = performance.now();
				typed = now - typedAt > TYPING_WINDOW_MS ? event.key : (typed + event.key).slice(-3);
				typedAt = now;
				stage.actions.setDuration(Number(typed) * MINUTE);
			}
		}
		event.preventDefault();
	});
}
