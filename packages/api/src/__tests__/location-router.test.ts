import { describe, expect, it } from "vitest";

import { locationInput, thin } from "../location/schema";
import { createTestApp, OTHER_USER } from "../testing";
import { DAY } from "../time/schema";

// 2026-11-06 10:00 in Tokyo.
const NOW = Date.parse("2026-11-06T01:00:00Z");
const MINUTE = 60_000;

async function setup() {
	const app = await createTestApp({ now: NOW });
	return {
		clock: app.clock,
		me: app.caller,
		other: await app.callerFor(OTHER_USER),
		sqlite: app.sqlite,
	};
}

const TOKYO_STATION = { latitude: 35.681_236, longitude: 139.767_125 };

describe("location router", () => {
	it("keeps points and returns the newest and a range", async () => {
		const { me } = await setup();
		await expect(me.location.latest()).resolves.toBeNull();

		await me.location.record({
			...TOKYO_STATION,
			accuracy: 12,
			battery: 80,
			recordedAt: NOW - 10 * MINUTE,
			speedKmh: 4.2,
		});
		await me.location.record({ latitude: 35.7, longitude: 139.7 });

		await expect(me.location.latest()).resolves.toEqual({
			accuracy: null,
			battery: null,
			latitude: 35.7,
			longitude: 139.7,
			recordedAt: NOW,
			speedKmh: null,
		});
		const points = await me.location.list({ from: NOW - DAY, to: NOW + 1 });
		expect(points.map((point) => point.recordedAt)).toEqual([
			NOW - 10 * MINUTE,
			NOW,
		]);
		expect(points[0]).toMatchObject({
			accuracy: 12,
			battery: 80,
			speedKmh: 4.2,
		});
	});

	it("keeps the first of two sends of the same moment", async () => {
		const { me } = await setup();
		const first = await me.location.record({
			...TOKYO_STATION,
			recordedAt: NOW - MINUTE,
		});
		const again = await me.location.record({
			latitude: 0,
			longitude: 0,
			recordedAt: NOW - MINUTE,
		});

		expect(first).toEqual({ recorded: true, recordedAt: NOW - MINUTE });
		expect(again).toEqual({ recorded: false, recordedAt: NOW - MINUTE });
		await expect(me.location.latest()).resolves.toMatchObject(TOKYO_STATION);
	});

	it("drops points older than 90 days when a new one arrives", async () => {
		const { clock, me, sqlite } = await setup();
		await me.location.record({ ...TOKYO_STATION, recordedAt: NOW - 91 * DAY });
		await me.location.record({ ...TOKYO_STATION, recordedAt: NOW - 89 * DAY });
		clock.now += MINUTE;
		await me.location.record(TOKYO_STATION);

		const count = sqlite
			.prepare("select count(*) as n from location_point")
			.get() as { n: number };
		expect(count.n).toBe(2);
	});

	it("refuses a time ahead of the server's clock and bad coordinates", async () => {
		const { me } = await setup();
		await expect(
			me.location.record({ ...TOKYO_STATION, recordedAt: NOW + 10 * MINUTE })
		).rejects.toThrow("future");
		await expect(
			me.location.record({ latitude: 91, longitude: 0 })
		).rejects.toThrow();
		await expect(
			me.location.list({ from: NOW - 8 * DAY, to: NOW })
		).rejects.toThrow("7 days");
	});

	it("shows each user only their own points", async () => {
		const { me, other } = await setup();
		await me.location.record(TOKYO_STATION);

		await expect(other.location.latest()).resolves.toBeNull();
		await expect(
			other.location.list({ from: NOW - DAY, to: NOW + 1 })
		).resolves.toEqual([]);
	});
});

describe("location input", () => {
	it("reads numbers sent as text and treats empty text as missing", () => {
		expect(
			locationInput.parse({
				accuracy: "",
				battery: "57",
				latitude: "35.68",
				longitude: "139.76",
				speedKmh: " ",
			})
		).toEqual({ battery: 57, latitude: 35.68, longitude: 139.76 });
		expect(
			locationInput.safeParse({ latitude: "", longitude: "1" }).success
		).toBe(false);
	});

	it("thins a long list evenly and keeps both ends", () => {
		const items = Array.from({ length: 10 }, (_, index) => index);
		expect(thin(items, 4)).toEqual([0, 3, 6, 9]);
		expect(thin(items, 20)).toBe(items);
	});
});
