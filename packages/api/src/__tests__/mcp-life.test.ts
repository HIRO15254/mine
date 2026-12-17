import { describe, expect, it, vi } from "vitest";

import type { FetchLike } from "../google/calendar";
import { recordSwitchBotWebhook } from "../home/events";
import { handleMcp } from "../mcp/server";
import type { ToolEnv } from "../mcp/tools";
import { createTestApp, TEST_USER } from "../testing";

// 2026-11-06 10:00 in Tokyo.
const NOW = Date.parse("2026-11-06T01:00:00Z");
const MINUTE = 60_000;

const ANSWERS: [string, unknown][] = [
	[
		"/devices",
		{
			deviceList: [
				{
					deviceId: "C271111EC0AB",
					deviceName: "玄関の鍵",
					deviceType: "Smart Lock",
				},
			],
			infraredRemoteList: [
				{
					deviceId: "IR1",
					deviceName: "エアコン",
					remoteType: "Air Conditioner",
				},
			],
		},
	],
	["/status", { lockState: "locked" }],
	["/scenes", [{ sceneId: "S1", sceneName: "おやすみ" }]],
];

function switchBot(fail = false) {
	return vi.fn<FetchLike>((input) => {
		const path = String(input);
		const body = ANSWERS.find(([end]) => path.endsWith(end))?.[1] ?? {};
		return Promise.resolve(
			fail
				? new Response("", { status: 503 })
				: Response.json({ body, statusCode: 100 })
		);
	});
}

async function setup(fetch = switchBot()) {
	const app = await createTestApp({ fetch, now: NOW });
	const env: ToolEnv = {
		caller: await app.callerFor(TEST_USER, "api-token"),
		now: NOW,
		timeZone: "Asia/Tokyo",
	};
	const call = async (name: string, args: Record<string, unknown> = {}) => {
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
		return {
			data: reply.result.isError ? null : JSON.parse(text),
			isError: reply.result.isError,
			text,
		};
	};
	return { app, call, fetch };
}

describe("location tools", () => {
	it("says when nothing has arrived, then gives the latest point", async () => {
		const { app, call } = await setup();
		await expect(call("get_location")).resolves.toMatchObject({
			data: { text: "位置はまだ届いていません" },
		});

		await app.caller.location.record({
			accuracy: 15.4,
			battery: 60,
			latitude: 35.681_236_49,
			longitude: 139.767_125,
			recordedAt: NOW - 12 * MINUTE,
		});

		const { data } = await call("get_location");
		expect(data).toEqual({
			accuracyM: 15,
			battery: 60,
			lat: 35.681_236,
			lng: 139.767_125,
			mapUrl:
				"https://www.google.com/maps/search/?api=1&query=35.681236,139.767125",
			minutesAgo: 12,
			time: "2026-11-06 09:48",
		});
	});

	it("lists a day's points in Tokyo time and refuses more than a week", async () => {
		const { app, call } = await setup();
		await app.caller.location.record({
			latitude: 35,
			longitude: 139,
			recordedAt: Date.parse("2026-11-05T14:59:00Z"),
			speedKmh: 3.14,
		});
		await app.caller.location.record({
			latitude: 35.1,
			longitude: 139.1,
			recordedAt: Date.parse("2026-11-05T15:30:00Z"),
		});

		const { data } = await call("list_locations", { from: "2026-11-06" });
		expect(data).toEqual({
			count: 1,
			points: [{ lat: 35.1, lng: 139.1, time: "2026-11-06 00:30" }],
		});
		const day = await call("list_locations", {
			from: "2026-11-05",
			to: "2026-11-05",
		});
		expect(day.data.points).toEqual([
			{ lat: 35, lng: 139, speedKmh: 3.1, time: "2026-11-05 23:59" },
		]);
		await expect(
			call("list_locations", { from: "2026-11-01", to: "2026-11-10" })
		).resolves.toMatchObject({ isError: true });
	});
});

describe("home tools", () => {
	it("lists, reads and controls devices once SwitchBot is linked", async () => {
		const { app, call, fetch } = await setup();
		await app.caller.home.link({ secret: "s", token: "t" });

		await expect(call("list_home_devices")).resolves.toMatchObject({
			data: {
				devices: [
					{ id: "C271111EC0AB", name: "玄関の鍵", type: "Smart Lock" },
					{
						id: "IR1",
						name: "エアコン",
						remote: true,
						type: "Air Conditioner",
					},
				],
			},
		});
		await expect(
			call("get_home_device", { id: "C271111EC0AB" })
		).resolves.toMatchObject({ data: { status: { lockState: "locked" } } });
		await expect(
			call("control_home_device", { command: "turnOff", id: "IR1" })
		).resolves.toMatchObject({ data: { text: "送りました: turnOff" } });
		await expect(call("list_home_scenes")).resolves.toMatchObject({
			data: { scenes: [{ id: "S1", name: "おやすみ" }] },
		});
		await expect(call("run_home_scene", { id: "S1" })).resolves.toMatchObject({
			data: { text: "実行しました" },
		});
		expect(fetch).toHaveBeenCalled();

		await recordSwitchBotWebhook(
			app.db,
			{ id: TEST_USER.id },
			{
				context: {
					deviceMac: "C271111EC0AB",
					deviceType: "WoLock",
					lockState: "UNLOCKED",
					timeOfSample: NOW - MINUTE,
				},
			},
			NOW
		);
		const { data } = await call("list_home_events", { from: "2026-11-06" });
		expect(data.events).toEqual([
			{
				detail: { command: "executeScene" },
				deviceId: "scene:S1",
				deviceType: "Scene",
				kind: "command",
				time: "2026-11-06 10:00",
			},
			{
				detail: { command: "turnOff" },
				device: "エアコン",
				deviceId: "IR1",
				kind: "command",
				time: "2026-11-06 10:00",
			},
			{
				detail: {
					deviceMac: "C271111EC0AB",
					deviceType: "WoLock",
					lockState: "UNLOCKED",
					timeOfSample: NOW - MINUTE,
				},
				device: "玄関の鍵",
				deviceId: "C271111EC0AB",
				deviceType: "WoLock",
				kind: "state",
				time: "2026-11-06 09:59",
			},
		]);
	});

	it("keeps the log readable when SwitchBot cannot name the devices", async () => {
		const { app, call } = await setup(switchBot(true));
		await recordSwitchBotWebhook(
			app.db,
			{ id: TEST_USER.id },
			{ context: { deviceMac: "AA" } },
			NOW
		);

		const { data } = await call("list_home_events", { from: "2026-11-06" });
		expect(data.events).toEqual([
			{
				detail: { deviceMac: "AA" },
				deviceId: "AA",
				kind: "state",
				time: "2026-11-06 10:00",
			},
		]);
		await expect(
			call("list_home_events", { from: "2026-10-01", to: "2026-11-06" })
		).resolves.toMatchObject({ isError: true });
	});
});
