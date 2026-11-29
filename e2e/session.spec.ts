import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { BRIDGE_HEADER } from "../src/core/now-playing.ts";
import { MINUTE } from "./app.ts";

// These tests need a session hub to themselves, so each runs its own server:
// the compiled one, exactly as `study` starts it. They also run on the real
// clock, because the hub stamps commands with the server's time.
const CLI = fileURLToPath(new URL("../build/cli/study.js", import.meta.url));

let server: ChildProcess;
let origin: string;

test.beforeEach(async () => {
	const probe = createServer();
	await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
	const { port } = probe.address() as AddressInfo;
	await new Promise<void>((resolve) => probe.close(() => resolve()));

	server = spawn(process.execPath, [CLI, "serve", "--port", String(port)], {
		stdio: ["ignore", "pipe", "inherit"],
	});
	await once(server.stdout as NonNullable<typeof server.stdout>, "data");
	origin = `http://127.0.0.1:${port}`;
});

test.afterEach(async () => {
	const gone = once(server, "exit");
	server.kill();
	await gone;
});

async function open(page: Page): Promise<void> {
	await page.route("**/api/spotify**", (route) =>
		route.fulfill({ json: { state: "unsupported" } }),
	);
	await page.goto(origin);
	await expect(page.getByRole("timer")).toBeVisible();
}

const session = async (request: APIRequestContext) =>
	(await request.get(`${origin}/api/session`)).json();

/** Sends a command the way the notch app does: no browser, but playing by the same rules. */
const command = (request: APIRequestContext, name: string) =>
	request.post(`${origin}/api/session/${name}`, {
		headers: { Origin: origin, [BRIDGE_HEADER]: "1" },
	});

test("the page keeps the server's status up to date", async ({ page, request }) => {
	expect(await session(request)).toEqual({ type: "status", rev: 0, pages: 0, status: null });
	await open(page);
	await expect
		.poll(() => session(request))
		.toMatchObject({
			pages: 1,
			status: { phase: "focus", totalMs: 25 * MINUTE, clock: { kind: "idle" }, todayMs: 0 },
		});

	const before = Date.now();
	await page.keyboard.press("Space");
	await expect.poll(async () => (await session(request)).status.clock.kind).toBe("running");
	const { deadline } = (await session(request)).status.clock;
	expect(deadline).toBeGreaterThanOrEqual(before + 25 * MINUTE);
	expect(deadline).toBeLessThanOrEqual(Date.now() + 25 * MINUTE);

	await page.keyboard.press("Space");
	await expect.poll(async () => (await session(request)).status.clock.kind).toBe("paused");

	await page.keyboard.press("r");
	await page.getByRole("button", { name: "stopwatch", exact: true }).click();
	await expect
		.poll(async () => (await session(request)).status)
		.toMatchObject({
			phase: "stopwatch",
			clock: { kind: "idle" },
			stretchEnds: [25 * MINUTE, 50 * MINUTE, 90 * MINUTE, 180 * MINUTE],
		});
});

test("the status outlives the page, so a countdown can be followed with the tab closed", async ({
	page,
	request,
}) => {
	await open(page);
	await page.keyboard.press("Space");
	await expect.poll(async () => (await session(request)).status?.clock.kind).toBe("running");
	const running = (await session(request)).status;
	await page.close();
	await expect.poll(async () => (await session(request)).pages).toBe(0);
	expect((await session(request)).status).toEqual(running);
});

test("start and pause from outside the page drive the timer", async ({ page, request }) => {
	await open(page);
	await expect.poll(async () => (await session(request)).pages).toBe(1);

	expect((await command(request, "start")).status()).toBe(202);
	await expect(page.getByRole("button", { name: "pause", exact: true })).toBeVisible();
	await expect(page.getByRole("timer")).toHaveAttribute("aria-label", /^(25:00|24:5\d) remaining$/);

	expect((await command(request, "pause")).status()).toBe(202);
	await expect(page.getByRole("button", { name: "resume" })).toBeVisible();
	await expect.poll(async () => (await session(request)).status.clock.kind).toBe("paused");

	expect((await command(request, "start")).status()).toBe(202);
	await expect(page.getByRole("button", { name: "pause", exact: true })).toBeVisible();
});

test("a command reaches every tab and they agree on the result", async ({
	page,
	context,
	request,
}) => {
	const other = await context.newPage();
	await open(page);
	await open(other);
	await expect.poll(async () => (await session(request)).pages).toBe(2);

	await command(request, "start");
	const stored = (tab: Page) => tab.evaluate(() => localStorage.getItem("lockin.timer.v1"));
	for (const tab of [page, other])
		await expect(tab.getByRole("button", { name: "pause", exact: true })).toBeVisible();
	// Both tabs ran the same stamped event, so there is one run, not two.
	expect(JSON.parse((await stored(page)) ?? "{}").run.id).toMatch(/^[0-9a-f-]{36}$/);
	expect(await stored(other)).toBe(await stored(page));
	const { rev } = await session(request);

	await command(request, "pause");
	for (const tab of [page, other])
		await expect(tab.getByRole("button", { name: "resume" })).toBeVisible();
	// Two tabs published the same new status. It counted once.
	await expect.poll(async () => (await session(request)).rev).toBe(rev + 1);
});

test("with no page open, a command is refused rather than lost", async ({ request }) => {
	const response = await command(request, "start");
	expect(response.status()).toBe(409);
	expect(await response.json()).toEqual({ pages: 0 });
});

test("the page republishes after the server restarts", async ({ page, request }) => {
	await open(page);
	await page.keyboard.press("Space");
	await expect.poll(async () => (await session(request)).status?.clock.kind).toBe("running");
	const before = (await session(request)).status;

	// Restart the server on the same port: it comes back knowing nothing.
	const port = new URL(origin).port;
	const gone = once(server, "exit");
	server.kill();
	await gone;
	server = spawn(process.execPath, [CLI, "serve", "--port", port], {
		stdio: ["ignore", "pipe", "inherit"],
	});
	await once(server.stdout as NonNullable<typeof server.stdout>, "data");

	await expect
		.poll(() => session(request), { timeout: 15_000 })
		.toMatchObject({ pages: 1, status: before });
});
