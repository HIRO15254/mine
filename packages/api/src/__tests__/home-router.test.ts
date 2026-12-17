import { describe, expect, it, vi } from "vitest";

import type { FetchLike } from "../google/calendar";
import {
	deviceIdFromMac,
	recordSwitchBotWebhook,
	SWITCHBOT_HOOK_PREFIX,
	webhookOwner,
} from "../home/events";
import { signedHeaders } from "../home/switchbot";
import { createTestApp, OTHER_USER, TEST_USER } from "../testing";
import { DAY } from "../time/schema";

// 2026-11-06 10:00 in Tokyo.
const NOW = Date.parse("2026-11-06T01:00:00Z");
const API = "https://api.switch-bot.com/v1.1";

const DEVICES = {
	deviceList: [
		{
			deviceId: "C271111EC0AB",
			deviceName: "玄関の鍵",
			deviceType: "Smart Lock",
			hubDeviceId: "FA7310762361",
		},
		{
			deviceId: "E2F6032048AB",
			deviceName: "カーテン",
			deviceType: "Curtain",
			hubDeviceId: "000000000000",
		},
	],
	infraredRemoteList: [
		{
			deviceId: "02-202008110034-13",
			deviceName: "エアコン",
			hubDeviceId: "FA7310762361",
			remoteType: "Air Conditioner",
		},
	],
};

interface Reply {
	body?: unknown;
	status?: number;
	statusCode?: number;
}

/** A SwitchBot API that answers each path with a canned reply. */
function switchBot(replies: Record<string, Reply> = {}) {
	return vi.fn<FetchLike>((input) => {
		const path = String(input).replace(API, "");
		const reply = replies[path] ?? { body: {} };
		return Promise.resolve(
			new Response(
				JSON.stringify({
					body: reply.body,
					message: "success",
					statusCode: reply.statusCode ?? 100,
				}),
				{ status: reply.status ?? 200 }
			)
		);
	});
}

async function setup(fetch = switchBot({ "/devices": { body: DEVICES } })) {
	const app = await createTestApp({ fetch, now: NOW });
	return {
		...app,
		fetch,
		me: app.caller,
		other: await app.callerFor(OTHER_USER),
		token: await app.callerFor(TEST_USER, "api-token"),
	};
}

async function linked(fetch?: ReturnType<typeof switchBot>) {
	const app = await setup(fetch);
	const { webhookKey } = await app.me.home.link({
		secret: "secret",
		token: "token",
	});
	return { ...app, webhookKey };
}

describe("home router", () => {
	it("says SwitchBot is not linked until it is", async () => {
		const { me, token } = await setup();

		await expect(me.home.connection()).resolves.toEqual({ linked: false });
		await expect(me.home.devices()).rejects.toThrow("SWITCHBOT_NOT_CONNECTED");
		await expect(token.home.link({ secret: "s", token: "t" })).rejects.toThrow(
			"API tokens"
		);
	});

	it("checks the token before linking and lists devices and remotes", async () => {
		const { fetch, me, webhookKey } = await linked();

		expect(webhookKey.startsWith(SWITCHBOT_HOOK_PREFIX)).toBe(true);
		await expect(me.home.connection()).resolves.toMatchObject({ linked: true });
		await expect(me.home.devices()).resolves.toEqual([
			{
				hubId: "FA7310762361",
				id: "C271111EC0AB",
				name: "玄関の鍵",
				remote: false,
				type: "Smart Lock",
			},
			{
				hubId: null,
				id: "E2F6032048AB",
				name: "カーテン",
				remote: false,
				type: "Curtain",
			},
			{
				hubId: "FA7310762361",
				id: "02-202008110034-13",
				name: "エアコン",
				remote: true,
				type: "Air Conditioner",
			},
		]);
		const init = fetch.mock.calls[0]?.[1];
		expect(init?.headers).toMatchObject({
			Authorization: "token",
			t: String(NOW),
		});
	});

	it("refuses a token SwitchBot rejects", async () => {
		const { me } = await setup(switchBot({ "/devices": { status: 401 } }));

		await expect(me.home.link({ secret: "s", token: "t" })).rejects.toThrow(
			"SWITCHBOT_AUTH_FAILED"
		);
		await expect(me.home.connection()).resolves.toEqual({ linked: false });
	});

	it("sends a command and logs it", async () => {
		const fetch = switchBot({
			"/devices": { body: DEVICES },
			"/devices/C271111EC0AB/status": { body: { lockState: "locked" } },
		});
		const { me } = await linked(fetch);

		await expect(me.home.status({ deviceId: "C271111EC0AB" })).resolves.toEqual(
			{ lockState: "locked" }
		);
		await expect(
			me.home.command({
				command: "setAll",
				deviceId: "02-202008110034-13",
				parameter: "26,2,1,on",
			})
		).resolves.toEqual({ sent: true });

		const sent = fetch.mock.calls.at(-1);
		expect(String(sent?.[0])).toBe(
			`${API}/devices/02-202008110034-13/commands`
		);
		expect(JSON.parse(String(sent?.[1]?.body))).toEqual({
			command: "setAll",
			commandType: "command",
			parameter: "26,2,1,on",
		});
		await expect(
			me.home.events({ from: NOW - DAY, to: NOW + 1 })
		).resolves.toEqual([
			{
				detail: { command: "setAll", parameter: "26,2,1,on" },
				deviceId: "02-202008110034-13",
				deviceType: null,
				kind: "command",
				occurredAt: NOW,
			},
		]);
	});

	it("explains SwitchBot's refusals", async () => {
		const { me } = await linked(
			switchBot({
				"/devices": { body: DEVICES },
				"/devices/X/commands": { statusCode: 161 },
				"/scenes": { status: 500 },
			})
		);

		await expect(
			me.home.command({ command: "turnOn", deviceId: "X" })
		).rejects.toThrow("offline");
		await expect(me.home.scenes()).rejects.toThrow("could not be reached");
		await expect(
			me.home.events({ from: NOW - DAY, to: NOW + 1 })
		).resolves.toEqual([]);
	});

	it("lists and runs scenes", async () => {
		const fetch = switchBot({
			"/devices": { body: DEVICES },
			"/scenes": { body: [{ sceneId: "S1", sceneName: "おやすみ" }] },
		});
		const { me } = await linked(fetch);

		await expect(me.home.scenes()).resolves.toEqual([
			{ id: "S1", name: "おやすみ" },
		]);
		await expect(me.home.runScene({ sceneId: "S1" })).resolves.toEqual({
			ran: true,
		});
		expect(String(fetch.mock.calls.at(-1)?.[0])).toBe(
			`${API}/scenes/S1/execute`
		);
		const [event] = await me.home.events({ from: NOW - DAY, to: NOW + 1 });
		expect(event).toMatchObject({ deviceId: "scene:S1", kind: "command" });
	});

	it("registers only this account's webhook address", async () => {
		const fetch = switchBot({ "/devices": { body: DEVICES } });
		const { me, webhookKey } = await linked(fetch);

		await expect(
			me.home.registerWebhook({
				url: "https://api.example.test/hooks/switchbot/mine_sb_wrong",
			})
		).rejects.toThrow("webhook");
		await expect(
			me.home.registerWebhook({
				url: `http://api.example.test/hooks/switchbot/${webhookKey}`,
			})
		).rejects.toThrow("webhook");
		const url = `https://api.example.test/hooks/switchbot/${webhookKey}`;
		await expect(me.home.registerWebhook({ url })).resolves.toEqual({
			registered: true,
		});
		expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body))).toEqual({
			action: "setupWebhook",
			deviceList: "ALL",
			url,
		});
	});

	it("unlinks, and asks for the token again when SwitchBot stops taking it", async () => {
		const fetch = switchBot({ "/devices": { body: DEVICES } });
		const { me } = await linked(fetch);
		fetch.mockResolvedValue(new Response("", { status: 401 }));

		await expect(me.home.devices()).rejects.toThrow("SWITCHBOT_AUTH_FAILED");
		await expect(me.home.unlink()).resolves.toEqual({ unlinked: true });
		await expect(me.home.unlink()).resolves.toEqual({ unlinked: false });
	});

	it("rejects ranges that are too long", async () => {
		const { me } = await setup();
		await expect(
			me.home.events({ from: NOW - 40 * DAY, to: NOW })
		).rejects.toThrow("31 days");
	});
});

describe("SwitchBot webhook", () => {
	it("stores what SwitchBot reports for the owner of the key", async () => {
		const { db, me, other, webhookKey } = await linked();
		const owner = await webhookOwner(db, webhookKey);
		expect(owner).toEqual({ email: TEST_USER.email, id: TEST_USER.id });
		await expect(webhookOwner(db, "mine_sb_unknown")).resolves.toBeNull();
		await expect(webhookOwner(db, "nope")).resolves.toBeNull();

		const stored = await recordSwitchBotWebhook(
			db,
			{ id: TEST_USER.id },
			{
				context: {
					deviceMac: "c2:71:11:1e:c0:ab",
					deviceType: "WoLock",
					lockState: "UNLOCKED",
					timeOfSample: (NOW - 60_000) / 1000,
				},
				eventType: "changeReport",
				eventVersion: "1",
			},
			NOW
		);
		expect(stored).toBe(true);
		await expect(
			me.home.events({ deviceId: "C271111EC0AB", from: NOW - DAY, to: NOW + 1 })
		).resolves.toEqual([
			{
				detail: {
					deviceMac: "c2:71:11:1e:c0:ab",
					deviceType: "WoLock",
					eventType: "changeReport",
					lockState: "UNLOCKED",
					timeOfSample: (NOW - 60_000) / 1000,
				},
				deviceId: "C271111EC0AB",
				deviceType: "WoLock",
				kind: "state",
				occurredAt: NOW - 60_000,
			},
		]);
		await expect(
			other.home.events({ from: NOW - DAY, to: NOW + 1 })
		).resolves.toEqual([]);
	});

	it("keeps a scene event, uses the arrival time without a sample time, and skips the rest", async () => {
		const { db, me } = await linked();
		const owner = { id: TEST_USER.id };

		await expect(
			recordSwitchBotWebhook(db, owner, { context: { sceneId: "S1" } }, NOW)
		).resolves.toBe(true);
		await expect(
			recordSwitchBotWebhook(
				db,
				owner,
				{ context: { deviceMac: "AA", timeOfSample: NOW + DAY } },
				NOW
			)
		).resolves.toBe(true);
		await expect(
			recordSwitchBotWebhook(db, owner, { context: {} }, NOW)
		).resolves.toBe(false);
		await expect(recordSwitchBotWebhook(db, owner, "text", NOW)).resolves.toBe(
			false
		);
		const events = await me.home.events({ from: NOW - DAY, to: NOW + 1 });
		expect(
			events.map((event) => [event.deviceId, event.occurredAt]).toSorted()
		).toEqual([
			["AA", NOW],
			["scene:S1", NOW],
		]);
	});

	it("reads device ids from MAC addresses", () => {
		expect(deviceIdFromMac("c2-71-11-1e-c0-ab")).toBe("C271111EC0AB");
	});
});

describe("SwitchBot signing", () => {
	it("signs as SwitchBot's own example does", async () => {
		const headers = await signedHeaders(
			{ secret: "secret", token: "token" },
			1_700_000_000_000,
			"nonce"
		);
		// HMAC-SHA256("secret", "token1700000000000nonce"), base64.
		const key = await crypto.subtle.importKey(
			"raw",
			new TextEncoder().encode("secret"),
			{ hash: "SHA-256", name: "HMAC" },
			false,
			["sign"]
		);
		const expected = btoa(
			String.fromCharCode(
				...new Uint8Array(
					await crypto.subtle.sign(
						"HMAC",
						key,
						new TextEncoder().encode("token1700000000000nonce")
					)
				)
			)
		);
		expect(headers).toMatchObject({
			Authorization: "token",
			nonce: "nonce",
			sign: expected,
			t: "1700000000000",
		});
	});
});
