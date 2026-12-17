import { describe, expect, it, vi } from "vitest";

import type { FetchLike } from "../google/calendar";
import { GOOGLE_HEALTH_SCOPES } from "../google/health";
import { handleMcp } from "../mcp/server";
import type { ToolEnv } from "../mcp/tools";
import { createTestApp, TEST_USER } from "../testing";

// 2026-11-06 10:00 in Tokyo.
const NOW = Date.parse("2026-11-06T01:00:00Z");
const MINUTE = 60_000;

const d = (day: number) => ({ date: { day, month: 11, year: 2026 } });

const ROLLUPS: Record<string, unknown[]> = {
	"active-zone-minutes": [
		{
			activeZoneMinutes: {
				sumInCardioHeartZone: "5",
				sumInFatBurnHeartZone: "20",
			},
			civilStartTime: d(5),
		},
	],
	distance: [{ civilStartTime: d(5), distance: { millimetersSum: "6543210" } }],
	floors: [{ civilStartTime: d(5), floors: { countSum: "12" } }],
	"heart-rate": [
		{
			civilStartTime: d(5),
			heartRate: {
				beatsPerMinuteAvg: 71.6,
				beatsPerMinuteMax: 151.2,
				beatsPerMinuteMin: 48.9,
			},
		},
		{ civilStartTime: d(30), heartRate: {} },
	],
	steps: [
		{ civilStartTime: d(5), steps: { countSum: "9012" } },
		{ civilStartTime: d(6), steps: {} },
	],
	"total-calories": [
		{ civilStartTime: d(5), totalCalories: { kcalSum: 2104.4 } },
	],
};

const LISTS: Record<string, unknown[]> = {
	"daily-heart-rate-variability": [
		{
			dailyHeartRateVariability: {
				averageHeartRateVariabilityMilliseconds: 41.27,
				date: d(5).date,
			},
		},
	],
	"daily-resting-heart-rate": [
		{ dailyRestingHeartRate: { beatsPerMinute: "57", date: d(5).date } },
		{ dailyRestingHeartRate: { beatsPerMinute: "58", date: d(1).date } },
	],
	sleep: [
		{
			sleep: {
				interval: {
					civilEndTime: d(5),
					endTime: "2026-11-04T22:00:00Z",
					startTime: "2026-11-04T15:00:00Z",
				},
				summary: {
					minutesAsleep: "390",
					minutesAwake: "30",
					stagesSummary: [
						{ minutes: "80", type: "DEEP" },
						{ minutes: "220", type: "LIGHT" },
						{ minutes: "90", type: "REM" },
					],
				},
			},
		},
		{
			sleep: {
				interval: {
					civilEndTime: d(5),
					endTime: "2026-11-05T05:30:00Z",
					startTime: "2026-11-05T05:00:00Z",
				},
				summary: { minutesAsleep: "25" },
			},
		},
		{ sleep: { interval: { endTime: "x", startTime: "x" } } },
		{
			sleep: {
				interval: {
					civilEndTime: d(20),
					endTime: "2026-11-20T00:00:00Z",
					startTime: "2026-11-19T15:00:00Z",
				},
			},
		},
	],
};

const DATA_TYPE = /dataTypes\/([^/]+)\/dataPoints(:dailyRollUp)?/;

function healthFetch(
	overrides: Record<string, () => Response> = {}
): ReturnType<typeof vi.fn<FetchLike>> {
	return vi.fn<FetchLike>((input) => {
		const url = new URL(String(input));
		const match = url.pathname.match(DATA_TYPE);
		const type = match?.[1] ?? "";
		const override = overrides[type];
		if (override) {
			return Promise.resolve(override());
		}
		if (match?.[2]) {
			return Promise.resolve(
				Response.json({ rollupDataPoints: ROLLUPS[type] ?? [] })
			);
		}
		return Promise.resolve(Response.json({ dataPoints: LISTS[type] ?? [] }));
	});
}

function denied(status: number, body: unknown) {
	return () => Response.json(body, { status });
}

async function setup(options: { fetch?: FetchLike; token?: string | null }) {
	const app = await createTestApp({
		fetch: options.fetch ?? healthFetch(),
		getGoogleAccessToken: () =>
			Promise.resolve(options.token === undefined ? "token" : options.token),
		now: NOW,
	});
	return app;
}

describe("health.connection", () => {
	it("is connected only when the Google sign-in carries every scope", async () => {
		const app = await setup({});
		await expect(app.caller.health.connection()).resolves.toEqual({
			connected: false,
			missing: GOOGLE_HEALTH_SCOPES,
			scopes: GOOGLE_HEALTH_SCOPES,
		});

		app.sqlite
			.prepare(
				"insert into account (id, account_id, provider_id, user_id, scope, created_at, updated_at) values (?, ?, ?, ?, ?, 0, 0)"
			)
			.run(
				"a1",
				"g1",
				"google",
				TEST_USER.id,
				["openid", "email", ...GOOGLE_HEALTH_SCOPES].join(",")
			);

		await expect(app.caller.health.connection()).resolves.toMatchObject({
			connected: true,
			missing: [],
		});
	});
});

describe("health.days", () => {
	it("gathers each day's activity, heart and sleep", async () => {
		const fetch = healthFetch({
			"daily-oxygen-saturation": denied(400, {
				error: { message: "Invalid filter" },
			}),
		});
		const app = await setup({ fetch });

		const result = await app.caller.health.days({
			from: "2026-11-05",
			to: "2026-11-06",
		});

		expect(result.unavailable).toEqual([
			{ kind: "daily-oxygen-saturation", reason: "Invalid filter" },
		]);
		expect(result.days).toEqual([
			{
				activeZoneMinutes: 25,
				caloriesKcal: 2104,
				date: "2026-11-05",
				distanceKm: 6.54,
				floors: 12,
				heartRate: { avg: 72, max: 151, min: 49 },
				hrvMs: 41.3,
				restingHeartRate: 57,
				sleep: {
					deepMinutes: 80,
					end: Date.parse("2026-11-04T22:00:00Z"),
					lightMinutes: 220,
					minutesAsleep: 415,
					minutesAwake: 30,
					remMinutes: 90,
					sessions: 2,
					start: Date.parse("2026-11-04T15:00:00Z"),
				},
				spo2Percent: null,
				steps: 9012,
			},
			{
				activeZoneMinutes: null,
				caloriesKcal: null,
				date: "2026-11-06",
				distanceKm: null,
				floors: null,
				heartRate: null,
				hrvMs: null,
				restingHeartRate: null,
				sleep: null,
				spo2Percent: null,
				steps: 0,
			},
		]);

		const rollUp = fetch.mock.calls.find(([input]) =>
			String(input).includes("/steps/dataPoints:dailyRollUp")
		);
		expect(JSON.parse(String(rollUp?.[1]?.body))).toEqual({
			range: {
				end: { date: { day: 7, month: 11, year: 2026 } },
				start: { date: { day: 5, month: 11, year: 2026 } },
			},
			windowSizeDays: 1,
		});
		const sleep = fetch.mock.calls.find(([input]) =>
			String(input).includes("/sleep/dataPoints")
		);
		const sleepUrl = new URL(String(sleep?.[0]));
		expect(sleepUrl.searchParams.get("filter")).toBe(
			'sleep.interval.civil_end_time >= "2026-11-05" AND sleep.interval.civil_end_time < "2026-11-07"'
		);
		expect(sleepUrl.searchParams.get("pageSize")).toBe("25");
		expect(rollUp?.[1]?.headers).toMatchObject({
			Authorization: "Bearer token",
		});
	});

	it("follows the next page of a roll-up", async () => {
		let page = 0;
		const fetch = healthFetch({
			steps: () => {
				page += 1;
				return page === 1
					? Response.json({
							nextPageToken: "p2",
							rollupDataPoints: [
								{ civilStartTime: d(5), steps: { countSum: "1" } },
							],
						})
					: Response.json({
							rollupDataPoints: [
								{ civilStartTime: d(6), steps: { countSum: "2" } },
							],
						});
			},
		});
		const app = await setup({ fetch });

		const { days } = await app.caller.health.days({
			from: "2026-11-05",
			to: "2026-11-06",
		});

		expect(days.map((day) => day.steps)).toEqual([1, 2]);
	});

	it("rejects ranges over 14 days or backwards", async () => {
		const app = await setup({});
		await expect(
			app.caller.health.days({ from: "2026-11-01", to: "2026-11-14" })
		).resolves.toBeDefined();
		await expect(
			app.caller.health.days({ from: "2026-11-01", to: "2026-11-15" })
		).rejects.toThrow("within 14 days");
		await expect(
			app.caller.health.days({ from: "2026-11-02", to: "2026-11-01" })
		).rejects.toThrow("within 14 days");
	});

	it.each([
		["no Google token", null, undefined, "GOOGLE_HEALTH_NOT_CONNECTED"],
		[
			"a rejected token",
			"token",
			denied(401, {}),
			"GOOGLE_HEALTH_NOT_CONNECTED",
		],
		[
			"a missing scope",
			"token",
			denied(403, {
				error: { details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] },
			}),
			"GOOGLE_HEALTH_NOT_CONNECTED",
		],
		[
			"a disabled API",
			"token",
			denied(403, { error: { details: [{ reason: "SERVICE_DISABLED" }] } }),
			"GOOGLE_HEALTH_API_DISABLED",
		],
		[
			"an outage",
			"token",
			denied(503, {}),
			"Google Health could not be reached",
		],
	] as const)("names %s", async (_label, token, steps, message) => {
		const app = await setup({
			fetch: healthFetch(steps ? { steps } : {}),
			token,
		});

		await expect(
			app.caller.health.days({ from: "2026-11-05", to: "2026-11-05" })
		).rejects.toThrow(message);
	});
});

describe("health.heartRate", () => {
	it("reads samples across pages, oldest first", async () => {
		let page = 0;
		const fetch = healthFetch({
			"heart-rate": () => {
				page += 1;
				return page === 1
					? Response.json({
							dataPoints: [
								{
									heartRate: {
										beatsPerMinute: "80",
										sampleTime: { physicalTime: "2026-11-06T00:50:00Z" },
									},
								},
								{ heartRate: { sampleTime: { physicalTime: "bad" } } },
							],
							nextPageToken: "p2",
						})
					: Response.json({
							dataPoints: [
								{
									heartRate: {
										beatsPerMinute: "70",
										sampleTime: { physicalTime: "2026-11-06T00:10:00Z" },
									},
								},
							],
						});
			},
		});
		const app = await setup({ fetch });

		await expect(
			app.caller.health.heartRate({ from: NOW - 60 * MINUTE, to: NOW })
		).resolves.toEqual({
			complete: true,
			samples: [
				{ at: Date.parse("2026-11-06T00:10:00Z"), bpm: 70 },
				{ at: Date.parse("2026-11-06T00:50:00Z"), bpm: 80 },
			],
		});
		const url = new URL(String(fetch.mock.calls[0]?.[0]));
		expect(url.searchParams.get("filter")).toBe(
			'heart_rate.sample_time.physical_time >= "2026-11-06T00:00:00.000Z" AND heart_rate.sample_time.physical_time < "2026-11-06T01:00:00.000Z"'
		);
		expect(url.searchParams.get("pageSize")).toBe("10000");
		expect(
			new URL(String(fetch.mock.calls[1]?.[0])).searchParams.get("pageToken")
		).toBe("p2");
	});

	it("stops after three pages and says so", async () => {
		const fetch = healthFetch({
			"heart-rate": () =>
				Response.json({ dataPoints: [], nextPageToken: "more" }),
		});
		const app = await setup({ fetch });

		await expect(
			app.caller.health.heartRate({ from: NOW - MINUTE, to: NOW })
		).resolves.toEqual({ complete: false, samples: [] });
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it("refuses more than a day and passes Google's complaint on", async () => {
		const app = await setup({
			fetch: healthFetch({
				"heart-rate": denied(400, { error: { message: "Bad filter" } }),
			}),
		});

		await expect(
			app.caller.health.heartRate({ from: NOW - 25 * 60 * MINUTE, to: NOW })
		).rejects.toThrow("within 24 hours");
		await expect(
			app.caller.health.heartRate({ from: NOW - MINUTE, to: NOW })
		).rejects.toThrow("Bad filter");
	});
});

describe("health tools", () => {
	async function tools(fetch: FetchLike) {
		const app = await setup({ fetch });
		const env: ToolEnv = {
			caller: await app.callerFor(TEST_USER, "api-token"),
			now: NOW,
			timeZone: "Asia/Tokyo",
		};
		return async (name: string, args: Record<string, unknown> = {}) => {
			const reply = (await handleMcp(
				JSON.stringify({
					id: 1,
					jsonrpc: "2.0",
					method: "tools/call",
					params: { arguments: args, name },
				}),
				() => env
			)) as { result: { content: Array<{ text: string }>; isError: boolean } };
			const text = reply.result.content[0]?.text ?? "";
			return reply.result.isError ? { error: text } : JSON.parse(text);
		};
	}

	it("summarises days in local time, defaulting to today", async () => {
		const call = await tools(healthFetch());

		await expect(call("get_health_summary")).resolves.toEqual({
			days: [{ date: "2026-11-06", steps: 0 }],
		});
		const summary = await call("get_health_summary", {
			from: "2026-11-05",
			to: "2026-11-05",
		});
		expect(summary.days[0]).toMatchObject({
			restingHeartRate: 57,
			sleep: {
				end: "2026-11-05 07:00",
				minutesAsleep: 415,
				sessions: 2,
				start: "2026-11-05 00:00",
			},
			steps: 9012,
		});
		await expect(
			call("get_health_summary", { from: "2026-11-01", to: "2026-11-20" })
		).resolves.toEqual({ error: "The range must be 14 days or less" });
	});

	it("gives the latest heart rate with a thinned series", async () => {
		const points = Array.from({ length: 300 }, (_, index) => ({
			heartRate: {
				beatsPerMinute: String(60 + (index % 30)),
				sampleTime: {
					physicalTime: new Date(NOW - (300 - index) * 10_000).toISOString(),
				},
			},
		}));
		const call = await tools(
			healthFetch({ "heart-rate": () => Response.json({ dataPoints: points }) })
		);

		const reply = await call("list_heart_rate", { hours: 2 });

		expect(reply).toMatchObject({
			average: 75,
			count: 300,
			latest: { bpm: 89, minutesAgo: 0, time: "2026-11-06 09:59" },
			max: 89,
			min: 60,
		});
		expect(reply.samples).toHaveLength(120);
		expect(reply.partial).toBeUndefined();
	});

	it("says when no heart rate has arrived", async () => {
		const call = await tools(healthFetch());

		await expect(call("list_heart_rate")).resolves.toEqual({
			text: "この時間の心拍はまだ届いていません",
		});
	});
});
