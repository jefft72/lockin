import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { refusal } from "../bridge/http.ts";
import {
	parseStatus,
	REMOTE_COMMANDS,
	type RemoteCommand,
	type RemoteEvent,
	SESSION_PATH,
	type SessionMessage,
	type Status,
} from "../src/core/status.ts";

/** Far more than a status needs. Anything longer is not one. */
const MAX_BODY_BYTES = 4096;
/** Often enough that a reader notices a dead connection well within a minute. */
const HEARTBEAT_MS = 15_000;
/** How long to wait for goodbyes to be written before giving up on them. */
const FAREWELL_MS = 250;
/** How long a command that asked for confirmation waits for a page to act on it. */
const CONFIRM_MS = 700;

type Role = "page" | "notch";
type Next = () => void;

export interface SessionHub {
	/** Connect-style middleware serving everything under `SESSION_PATH`. */
	handle(request: IncomingMessage, response: ServerResponse, next: Next): void;
	/** Whether a notch app is listening right now. */
	readonly notchConnected: boolean;
	/** The latest status any page has published, if one has. */
	readonly status: Status | null;
	/** Calls `listener` with each new status. Returns a function that stops it. */
	watch(listener: (status: Status) => void): () => void;
	/** Tells every listener the server is going away on purpose, then lets go of them. */
	close(): Promise<void>;
}

function reply(response: ServerResponse, status: number, body?: unknown): void {
	response.statusCode = status;
	response.setHeader("Cache-Control", "no-store");
	if (body === undefined) {
		response.end();
		return;
	}
	response.setHeader("Content-Type", "application/json");
	response.end(JSON.stringify(body));
}

/** Reads a small request body, or null if it is too big or the request breaks off. */
function readBody(request: IncomingMessage): Promise<string | null> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		let size = 0;
		request.on("data", (chunk: Buffer) => {
			size += chunk.length;
			// Past the limit, keep reading but keep nothing, so the refusal can
			// still be delivered to a sender that is mid-upload.
			if (size <= MAX_BODY_BYTES) chunks.push(chunk);
			else resolve(null);
		});
		request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		request.on("error", () => resolve(null));
	});
}

const isCommand = (action: string): action is RemoteCommand =>
	REMOTE_COMMANDS.includes(action as RemoteCommand);

/**
 * The meeting point between the page, which owns the timer, and anything else
 * on this machine that wants to show it. Pages publish their status here, and
 * every listener gets it as a stream. Commands travel the other way: they are
 * stamped here with one time and one id and handed to every open page, so
 * however many tabs act on one, they all arrive at the same state.
 */
export function sessionHub(
	now: () => number = Date.now,
	newId: () => string = randomUUID,
): SessionHub {
	const listeners = new Map<ServerResponse, Role>();
	const watchers = new Set<(status: Status) => void>();
	let status: Status | null = null;
	/** The status as it was received, to tell a change from a repeat. */
	let fingerprint = "";
	let rev = 0;

	const count = (role: Role) => [...listeners.values()].filter((r) => r === role).length;
	const current = (): SessionMessage => ({ type: "status", rev, pages: count("page"), status });
	// One message per line: a reader can treat every `data:` line as complete.
	const write = (response: ServerResponse, message: SessionMessage) =>
		response.write(`data: ${JSON.stringify(message)}\n\n`);
	const broadcast = (message: SessionMessage, role?: Role) => {
		for (const [response, listenerRole] of listeners) {
			if (role === undefined || role === listenerRole) write(response, message);
		}
	};

	const heartbeat = setInterval(() => {
		for (const response of listeners.keys()) response.write(": beat\n\n");
	}, HEARTBEAT_MS);
	heartbeat.unref();

	function subscribe(request: IncomingMessage, response: ServerResponse, role: Role): void {
		response.writeHead(200, {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-store",
			Connection: "keep-alive",
		});
		listeners.set(response, role);
		request.on("close", () => {
			if (!listeners.delete(response)) return;
			// Whether anyone can act on a command just changed.
			if (role === "page") broadcast(current());
		});
		// A new page changes the count for everyone. Anyone else only needs catching up.
		if (role === "page") broadcast(current());
		else write(response, current());
	}

	async function publish(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const body = await readBody(request);
		let parsed: Status | null = null;
		try {
			if (body !== null) parsed = parseStatus(JSON.parse(body));
		} catch {
			// Not JSON, so not a status.
		}
		if (!parsed) {
			// Whatever is left of an oversized upload is not worth waiting for.
			if (body === null) response.setHeader("Connection", "close");
			reply(response, body === null ? 413 : 400);
			return;
		}
		// Every open tab publishes the same status. Only the first one is news.
		const incoming = JSON.stringify(parsed);
		if (incoming !== fingerprint) {
			fingerprint = incoming;
			status = parsed;
			rev += 1;
			broadcast(current());
			for (const watcher of [...watchers]) watcher(parsed);
		}
		reply(response, 204);
	}

	/** Resolves true once the clock is, or stops being, running. False if it takes too long. */
	function settled(running: boolean): Promise<boolean> {
		const done = () => (status?.clock.kind === "running") === running;
		if (done()) return Promise.resolve(true);
		return new Promise((resolve) => {
			const finish = (result: boolean) => {
				clearTimeout(timer);
				watchers.delete(check);
				resolve(result);
			};
			const check = () => {
				if (done()) finish(true);
			};
			const timer = setTimeout(() => finish(false), CONFIRM_MS);
			watchers.add(check);
		});
	}

	async function command(
		response: ServerResponse,
		name: RemoteCommand,
		confirm: boolean,
	): Promise<void> {
		const pages = count("page");
		if (pages === 0) {
			// With no page open there is nothing to carry the command out.
			reply(response, 409, { pages });
			return;
		}
		const event: RemoteEvent =
			name === "start" ? { type: name, now: now(), id: newId() } : { type: name, now: now() };
		broadcast({ type: "command", event }, "page");
		if (!confirm) {
			reply(response, 202, { pages });
			return;
		}
		// The caller is about to do something that cannot wait, like let the Mac
		// sleep, and needs to know the page really got there first.
		reply(response, 200, { pages, confirmed: await settled(name === "start") });
	}

	return {
		get notchConnected() {
			return count("notch") > 0;
		},
		get status() {
			return status;
		},
		watch(listener) {
			watchers.add(listener);
			return () => watchers.delete(listener);
		},

		handle(request, response, next) {
			const url = new URL(request.url ?? "/", "http://localhost");
			if (url.pathname !== SESSION_PATH && !url.pathname.startsWith(`${SESSION_PATH}/`)) {
				next();
				return;
			}
			const action = url.pathname.slice(SESSION_PATH.length + 1);
			const { method } = request;
			const read = method === "GET" && (action === "" || action === "events");
			const write = (method === "PUT" && action === "") || (method === "POST" && isCommand(action));
			if (!read && !write) {
				reply(response, action === "" || action === "events" || isCommand(action) ? 405 : 404);
				return;
			}
			const refused = refusal(request, write);
			if (refused !== null) {
				reply(response, refused);
				return;
			}
			if (method === "PUT") void publish(request, response);
			else if (isCommand(action)) void command(response, action, url.searchParams.has("confirm"));
			else if (action === "events") {
				subscribe(request, response, url.searchParams.get("role") === "page" ? "page" : "notch");
			} else reply(response, 200, current());
		},

		async close() {
			clearInterval(heartbeat);
			const leaving = [...listeners.keys()];
			listeners.clear();
			const farewells = leaving.map(
				(response) =>
					new Promise<void>((resolve) => {
						response.end(
							`data: ${JSON.stringify({ type: "bye" } satisfies SessionMessage)}\n\n`,
							resolve,
						);
					}),
			);
			const patience = new Promise<void>((resolve) => setTimeout(resolve, FAREWELL_MS).unref());
			await Promise.race([Promise.all(farewells), patience]);
		},
	};
}
