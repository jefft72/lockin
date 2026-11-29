import { advance, bankSession, clearBoard, elapse, expect, MINUTE, test } from "./app.ts";

const prefs = (page: import("@playwright/test").Page) =>
	page.evaluate(() => JSON.parse(localStorage.getItem("lockin.prefs.v1") ?? "null"));

test.describe("the daily goal", () => {
	test("starts at five hours and fills as sessions are banked", async ({ app }) => {
		const bar = app.getByRole("progressbar", { name: "today's goal" });
		await expect(app.locator(".goal")).toContainText("goal 0m / 5h");
		await expect(bar).toHaveAttribute("aria-valuenow", "0");
		await bankSession(app, 90);
		await expect(app.locator(".goal")).toContainText("goal 1h 30m / 5h");
		await expect(bar).toHaveAttribute("aria-valuenow", "30");
	});

	test("moves in half hours, within bounds, and is remembered", async ({ app }) => {
		const goal = app.locator(".goal");
		await app.getByRole("button", { name: "raise the goal" }).click();
		await expect(goal).toContainText("/ 5h 30m");
		for (let i = 0; i < 12; i++) await app.getByRole("button", { name: "lower the goal" }).click();
		await expect(goal).toContainText("/ 30m");
		await app.reload();
		await expect(app.locator(".goal")).toContainText("goal 0m / 30m");
		expect((await prefs(app)).goalMs).toBe(30 * MINUTE);
	});

	test("resets with the day", async ({ app }) => {
		await bankSession(app, 60);
		await clearBoard(app);
		await expect(app.locator(".goal")).toContainText("goal 1h 00m / 5h");
		await advance(app, 16 * 60 * MINUTE);
		await expect(app.locator(".goal")).toContainText("goal 0m / 5h");
	});

	test("reaching it goes up on the board, once", async ({ app }) => {
		for (let i = 0; i < 8; i++) await app.getByRole("button", { name: "lower the goal" }).click();
		await expect(app.locator(".goal")).toContainText("/ 1h");

		await bankSession(app, 45);
		await elapse(app, 1500);
		const board = app.locator(".board");
		await expect(board).toHaveAttribute("aria-label", "reward: FIRST DEPOSIT");
		await app.keyboard.press("Escape");

		// The session that crosses the line announces the goal ahead of anything else.
		await bankSession(app, 25);
		await elapse(app, 1500);
		await expect(board).toHaveAttribute("aria-label", "reward: DAILY GOAL");
		await app.keyboard.press("Escape");
		await expect(app.getByRole("progressbar", { name: "today's goal" })).toHaveAttribute(
			"aria-valuenow",
			"100",
		);
		await expect(app.locator(".goal")).toContainText("goal 1h 10m / 1h");

		await bankSession(app, 25);
		await elapse(app, 1500);
		await expect(board).toBeHidden();
	});
});

test.describe("switches", () => {
	test("are all on to begin with, and each remembers being turned off", async ({ app }) => {
		for (const name of ["sound", "music pause", "sleep pause"]) {
			const control = app.getByRole("button", { name: `${name} on` });
			await expect(control).toHaveAttribute("aria-pressed", "true");
			await control.click();
			await expect(app.getByRole("button", { name: `${name} off` })).toHaveAttribute(
				"aria-pressed",
				"false",
			);
		}
		expect(await prefs(app)).toMatchObject({
			sound: false,
			pauseMusic: false,
			pauseWhenAway: false,
		});
		await app.reload();
		for (const name of ["sound", "music pause", "sleep pause"]) {
			await expect(app.getByRole("button", { name: `${name} off` })).toBeVisible();
		}
	});

	test("m still mutes", async ({ app }) => {
		await app.keyboard.press("m");
		await expect(app.getByRole("button", { name: "sound off" })).toBeVisible();
		await app.keyboard.press("m");
		await expect(app.getByRole("button", { name: "sound on" })).toBeVisible();
	});

	test("keep what an older version saved", async ({ app }) => {
		await app.evaluate(() =>
			localStorage.setItem("lockin.prefs.v1", JSON.stringify({ sound: false })),
		);
		await app.reload();
		await expect(app.getByRole("button", { name: "sound off" })).toBeVisible();
		await expect(app.getByRole("button", { name: "music pause on" })).toBeVisible();
		await expect(app.locator(".goal")).toContainText("/ 5h");
	});

	test("follow a change made in another tab", async ({ app, context }) => {
		const other = await context.newPage();
		await other.route("**/api/**", (route) => route.fulfill({ status: 404 }));
		await other.goto("/");
		await other.getByRole("button", { name: "raise the goal" }).click();
		await other.getByRole("button", { name: "sleep pause on" }).click();
		await expect(app.locator(".goal")).toContainText("/ 5h 30m");
		await expect(app.getByRole("button", { name: "sleep pause off" })).toBeVisible();
	});
});
