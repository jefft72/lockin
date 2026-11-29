import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { BRIDGE_HEADER } from "../src/core/now-playing.ts";
import { defaultPrefs } from "../src/core/prefs.ts";
import { summarize } from "../src/core/stats.ts";
import { SESSION_PATH, type SessionMessage, type Status, statusOf } from "../src/core/status.ts";
import { initialState, MINUTE, reduce } from "../src/core/timer.ts";
import { type SessionHub, sessionHub } from "./session.ts";

const T0 = 1_800_000_000_000;
const idle: Status = statusOf(initialState, summarize([], T0), defaultPrefs);
const running: Status = statusOf(
	reduce(initialState, { type: "start", now: T0, id: "run-1" })[0],
	summarize([], T0),
	defaultPrefs,
);

let server: Server | undefined;
let hub: SessionHub;
let origin: string;
const streams: Array<{ close(): void }> = [];

async function serve(): Promise<void> {
	let ids = 0;
	hub = sessionHub(
		() => T0 + 5 * MINUTE,
		() => `id-${++ids}`,
	);
	server = createServer((req, res) => {
		hub.handle(req, res, () => {
			res.statusCode = 404;
			res.end("not the hub");
		});
	});
	await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
	for (const stream of streams.splice(0)) stream.close();
	await hub.close();
	await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
	server = undefined;
});

const trusted = () => ({
	Origin: origin,
	[BRIDGE_HEADER]: "1",
	"Content-Type": "application/json",
});

const publish = (status: unknown, headers: Record<string, string> = trusted()) =>
	fetch(origin + SESSION_PATH, { method: "PUT", headers, body: JSON.stringify(status) });

const send = (command: string, headers: Record<string, string> = trusted()) =>
	fetch(`${origin}${SESSION_PATH}/${command}`, { method: "POST", headers });

const current = async () => (await fetch(origin + SESSION_PATH)).json() as Promise<SessionMessage>;

/** Opens the event stream and collects what arrives, one message per `data:` line. */
function listen(role: "page" | "notch") {
	const messages: SessionMessage[] = [];
	let ended = false;
	let wake = () => {};
	const req = request(`${origin}${SESSION_PATH}/events?role=${role}`, (response) => {
		response.setEncoding("utf8");
		let buffer = "";
		response.on("data", (chunk: string) => {
			buffer += chunk;
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				if (line.startsWith("data: ")) messages.push(JSON.parse(line.slice(6)));
			}
			wake();
		});
		response.on("end", () => {
			ended = true;
			wake();
		});
	});
	req.on("error", () => {});
	req.end();
	const stream = {
		messages,
		get ended() {
			return ended;
		},
		close: () => req.destroy(),
		/** Resolves once `count` messages have arrived. */
		async until(count: number): Promise<SessionMessage[]> {
			while (messages.length < count && !ended) {
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
			}
			return messages;
		},
	};
	streams.push(stream);
	return stream;
}

describe("publishing", () => {
	it("starts with no status", async () => {
		await serve();
		expect(await current()).toEqual({ type: "status", rev: 0, pages: 0, status: null });
	});

	it("keeps the latest status and counts each change once", async () => {
		await serve();
		expect((await publish(idle)).status).toBe(204);
		expect(await current()).toEqual({ type: "status", rev: 1, pages: 0, status: idle });
		// A second tab saying the same thing is not a change.
		await publish(idle);
		expect((await current()).type === "status" && (await current())).toMatchObject({ rev: 1 });
		await publish(running);
		expect(await current()).toEqual({ type: "status", rev: 2, pages: 0, status: running });
	});

	it("refuses anything that is not a status", async () => {
		await serve();
		for (const body of [{}, { ...idle, phase: "nap" }, "status"]) {
			expect((await publish(body)).status).toBe(400);
		}
		expect((await publish("x".repeat(100_000))).status).toBe(413);
		const raw = await fetch(origin + SESSION_PATH, {
			method: "PUT",
			headers: trusted(),
			body: "{",
		});
		expect(raw.status).toBe(400);
		expect(await current()).toMatchObject({ rev: 0, status: null });
	});

	it("refuses to be written by another site", async () => {
		await serve();
		const attempts: Record<string, string>[] = [
			{},
			{ Origin: origin },
			{ [BRIDGE_HEADER]: "1" },
			{ ...trusted(), Origin: "https://evil.example" },
		];
		for (const headers of attempts) {
			expect((await publish(running, headers)).status).toBe(403);
			expect((await send("start", headers)).status).toBe(403);
		}
		expect(await current()).toMatchObject({ rev: 0, status: null });
	});
});

describe("the event stream", () => {
	it("catches a new listener up, then sends each change", async () => {
		await serve();
		await publish(idle);
		const notch = listen("notch");
		expect(await notch.until(1)).toEqual([{ type: "status", rev: 1, pages: 0, status: idle }]);
		expect(hub.notchConnected).toBe(true);
		await publish(running);
		expect((await notch.until(2))[1]).toEqual({
			type: "status",
			rev: 2,
			pages: 0,
			status: running,
		});
	});

	it("tells everyone when a page comes and goes", async () => {
		await serve();
		const notch = listen("notch");
		await notch.until(1);
		const page = listen("page");
		expect((await notch.until(2))[1]).toMatchObject({ type: "status", pages: 1 });
		expect((await page.until(1))[0]).toMatchObject({ type: "status", pages: 1 });
		expect(hub.notchConnected).toBe(true);
		page.close();
		expect((await notch.until(3))[2]).toMatchObject({ type: "status", pages: 0 });
	});

	it("says goodbye when the hub closes", async () => {
		await serve();
		const notch = listen("notch");
		await notch.until(1);
		await hub.close();
		expect((await notch.until(2))[1]).toEqual({ type: "bye" });
		expect(notch.ended).toBe(true);
		expect(hub.notchConnected).toBe(false);
	});
});

describe("commands", () => {
	it("hands every open page the same stamped event, and nobody else", async () => {
		await serve();
		const notch = listen("notch");
		const [first, second] = [listen("page"), listen("page")];
		await Promise.all([first.until(2), second.until(1), notch.until(3)]);

		const response = await send("start");
		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({ pages: 2 });
		const event = { type: "command", event: { type: "start", now: T0 + 5 * MINUTE, id: "id-1" } };
		expect((await first.until(3)).at(-1)).toEqual(event);
		expect((await second.until(2)).at(-1)).toEqual(event);

		await send("pause");
		expect((await first.until(4)).at(-1)).toEqual({
			type: "command",
			event: { type: "pause", now: T0 + 5 * MINUTE },
		});
		expect(notch.messages.every((message) => message.type === "status")).toBe(true);
	});

	it("can wait to hear that a page carried it out", async () => {
		await serve();
		await publish(running);
		listen("page");
		// A page that does as it is told: on a pause command it publishes a paused status.
		const paused: Status = { ...running, clock: { kind: "paused", remainingMs: 20 * MINUTE } };
		const obeying = (async () => {
			await new Promise((resolve) => setTimeout(resolve, 60));
			await publish(paused);
		})();
		const response = await fetch(`${origin}${SESSION_PATH}/pause?confirm=1`, {
			method: "POST",
			headers: trusted(),
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ pages: 1, confirmed: true });
		await obeying;

		// Already paused: confirmed at once, with nothing left to wait for.
		const again = await fetch(`${origin}${SESSION_PATH}/pause?confirm=1`, {
			method: "POST",
			headers: trusted(),
		});
		expect(await again.json()).toEqual({ pages: 1, confirmed: true });
	});

	it("gives up waiting on a page that never acts", async () => {
		await serve();
		await publish(running);
		listen("page");
		const before = Date.now();
		const response = await fetch(`${origin}${SESSION_PATH}/pause?confirm=1`, {
			method: "POST",
			headers: trusted(),
		});
		expect(await response.json()).toEqual({ pages: 1, confirmed: false });
		expect(Date.now() - before).toBeLessThan(2000);
	});

	it("says so when no page is open to carry one out", async () => {
		await serve();
		const response = await send("start");
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ pages: 0 });
	});

	it("offers nothing that could bank or throw away a session", async () => {
		await serve();
		listen("page");
		for (const command of ["bank", "reset", "setDuration"]) {
			expect((await send(command)).status).toBe(404);
		}
	});
});

describe("watching", () => {
	it("hears each new status once, until it stops listening", async () => {
		await serve();
		const heard: Status[] = [];
		const stop = hub.watch((status) => heard.push(status));
		expect(hub.status).toBeNull();
		await publish(idle);
		await publish(idle);
		await publish(running);
		expect(heard).toEqual([idle, running]);
		expect(hub.status).toEqual(running);
		stop();
		await publish(idle);
		expect(heard).toHaveLength(2);
	});
});

describe("routing", () => {
	it("leaves other paths alone and rejects wrong methods", async () => {
		await serve();
		expect(await (await fetch(`${origin}/api/sessions`)).text()).toBe("not the hub");
		expect(
			(await fetch(origin + SESSION_PATH, { method: "DELETE", headers: trusted() })).status,
		).toBe(405);
		expect((await fetch(`${origin}${SESSION_PATH}/start`)).status).toBe(405);
		expect(
			(await fetch(`${origin}${SESSION_PATH}/events`, { method: "POST", headers: trusted() }))
				.status,
		).toBe(405);
	});

	it("refuses a rebound hostname", async () => {
		await serve();
		const status = await new Promise<number | undefined>((resolve, reject) => {
			request(origin + SESSION_PATH, { headers: { Host: "evil.example" } }, (response) => {
				response.resume();
				resolve(response.statusCode);
			})
				.on("error", reject)
				.end();
		});
		expect(status).toBe(403);
	});
});
