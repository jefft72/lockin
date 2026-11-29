import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";

// The real notch app, following a real server, with a real page: everything
// between the Mac locking and the timer pausing. It puts a window over the
// notch of whatever Mac runs it, so it only runs where it was asked for.
const CLI = fileURLToPath(new URL("../build/cli/study.js", import.meta.url));
const NOTCH = fileURLToPath(
	new URL("../native/LockinNotch.app/Contents/MacOS/LockinNotch", import.meta.url),
);

test.skip(
	!process.env.LOCKIN_E2E_NOTCH,
	"set LOCKIN_E2E_NOTCH=1 to run against the real notch app",
);
test.skip(() => !existsSync(NOTCH), "the notch app has not been built");
test.describe.configure({ mode: "serial" });

let server: ChildProcess;
let notch: ChildProcess;
let origin: string;
let logFile: string;

const log = () => readFileSync(logFile, "utf8");
/** How many times the notch app has logged a line containing `text`. */
const logged = (text: string) =>
	log()
		.split("\n")
		.filter((line) => line.includes(text)).length;

// The notch app takes these two signals as the screen locking and unlocking
// when it is started for a rehearsal.
const lock = () => notch.kill("SIGUSR1");
const unlock = () => notch.kill("SIGUSR2");

test.beforeEach(async () => {
	const probe = createServer();
	await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
	const { port } = probe.address() as AddressInfo;
	await new Promise<void>((resolve) => probe.close(() => resolve()));
	origin = `http://127.0.0.1:${port}`;

	server = spawn(process.execPath, [CLI, "serve", "--port", String(port)], {
		stdio: ["ignore", "pipe", "inherit"],
	});
	await once(server.stdout as NonNullable<typeof server.stdout>, "data");

	logFile = test.info().outputPath("notch.log");
	const out = openSync(logFile, "w");
	notch = spawn(NOTCH, ["--port", String(port)], {
		env: { ...process.env, LOCKIN_NOTCH_SIGNALS: "1" },
		stdio: ["ignore", out, out],
	});
	await expect
		.poll(async () => (await (await fetch(`${origin}/api/lockin`)).json()).notch)
		.toBe(true);
});

test.afterEach(async () => {
	if (notch.exitCode === null) notch.kill();
	if (server.exitCode === null) {
		const gone = once(server, "exit");
		server.kill();
		await gone;
	}
});

async function open(page: Page): Promise<void> {
	await page.goto(origin);
	await expect(page.getByRole("timer")).toBeVisible();
	// Whatever music is really playing on this Mac is none of a test's business.
	await page.getByRole("button", { name: "music pause on" }).click();
	await expect.poll(() => logged("pages 1")).toBeGreaterThan(0);
}

const timerButton = (page: Page, name: string) =>
	page.locator(".controls").getByRole("button", { name, exact: true });

test("a running session pauses when the screen locks and resumes when it unlocks", async ({
	page,
}) => {
	await open(page);
	await page.keyboard.press("Space");
	await expect.poll(() => logged("running")).toBeGreaterThan(0);

	lock();
	await expect(timerButton(page, "resume")).toBeVisible();
	// The notch app knew the pause had landed before it carried on.
	expect(logged("away (locked): paused the session")).toBe(1);
	const paused = await page.evaluate(() => localStorage.getItem("lockin.timer.v1"));
	await page.waitForTimeout(1500);
	expect(await page.evaluate(() => localStorage.getItem("lockin.timer.v1"))).toBe(paused);

	unlock();
	await expect(timerButton(page, "pause")).toBeVisible();
	expect(logged("back (locked): resuming the session")).toBe(1);
});

test("a session paused by hand stays paused through a lock", async ({ page }) => {
	await open(page);
	await page.keyboard.press("Space");
	await page.keyboard.press("Space");
	await expect.poll(() => logged("paused")).toBeGreaterThan(0);

	lock();
	await expect.poll(() => logged("away (locked): nothing to pause")).toBe(1);
	unlock();
	await expect.poll(() => logged("back (locked): nothing to resume")).toBe(1);
	await expect(timerButton(page, "resume")).toBeVisible();
});

test("a break keeps running through a lock", async ({ page }) => {
	await open(page);
	await page.getByRole("button", { name: "break", exact: true }).click();
	await page.keyboard.press("Space");
	await expect.poll(() => logged("break 05:00 running")).toBeGreaterThan(0);

	lock();
	await expect.poll(() => logged("away (locked): nothing to pause")).toBe(1);
	await expect(timerButton(page, "pause")).toBeVisible();
});

test("switched off, a lock leaves a running session alone", async ({ page }) => {
	await open(page);
	await page.getByRole("button", { name: "sleep pause on" }).click();
	await page.keyboard.press("Space");
	await expect.poll(() => logged("running")).toBeGreaterThan(0);

	lock();
	await expect.poll(() => logged("away (locked): nothing to pause")).toBe(1);
	await expect(timerButton(page, "pause")).toBeVisible();
});

test("shows the countdown beside the notch, opens when time is up, and leaves with the server", async ({
	page,
}) => {
	await open(page);
	await expect.poll(() => logged("mode hidden")).toBe(1);
	await page.keyboard.press("1");
	await page.keyboard.press("Space");
	await expect.poll(() => logged("mode collapsed")).toBe(1);

	// A one minute session, for real.
	test.setTimeout(100_000);
	await expect.poll(() => logged("time is up: FOCUS DONE"), { timeout: 75_000 }).toBe(1);
	await expect.poll(() => logged("mode expanded")).toBe(1);
	await expect(page.locator(".session")).toContainText("1m");

	const gone = once(notch, "exit");
	server.kill();
	await gone;
	expect(log()).toContain("server gone, quitting");
});
