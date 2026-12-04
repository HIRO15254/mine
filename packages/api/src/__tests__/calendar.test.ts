import { describe, expect, it, vi } from "vitest";

import type { FetchLike } from "../google/calendar";
import { createTestApp, OTHER_USER } from "../testing";

const EVENTS_PATH = /\/calendars\/([^/]+)\/events$/;

const calendarList = {
	items: [
		{
			id: "holidays",
			summary: "日本の祝日",
			backgroundColor: "#16a765",
			selected: true,
			accessRole: "reader",
		},
		{
			id: "me@example.com",
			summary: "me@example.com",
			backgroundColor: "#9fe1e7",
			primary: true,
			selected: true,
			accessRole: "owner",
		},
		{ id: "hidden", summary: "Hidden", selected: false },
	],
};

const eventsByCalendar: Record<string, unknown> = {
	"me@example.com": {
		items: [
			{
				id: "e1",
				summary: "打ち合わせ",
				description: "議題",
				recurringEventId: "weekly",
				colorId: "11",
				extendedProperties: { private: { mineProjectId: "p1" } },
				start: { dateTime: "2026-11-05T10:00:00+09:00" },
				end: { dateTime: "2026-11-05T11:00:00+09:00" },
				htmlLink: "https://calendar.google.com/e1",
			},
			{
				id: "e2",
				status: "cancelled",
				start: { dateTime: "2026-11-05T12:00:00+09:00" },
				end: { dateTime: "2026-11-05T13:00:00+09:00" },
			},
		],
	},
	holidays: {
		items: [
			{
				id: "h1",
				summary: "文化の日",
				start: { date: "2026-11-03" },
				end: { date: "2026-11-04" },
			},
		],
	},
};

function googleFetch(overrides: { status?: number; body?: string } = {}) {
	return vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
		if (overrides.status) {
			return Promise.resolve(
				new Response(overrides.body ?? "", { status: overrides.status })
			);
		}
		const url = new URL(String(input));
		if (url.pathname.endsWith("/users/me/calendarList")) {
			return Promise.resolve(Response.json(calendarList));
		}
		const match = url.pathname.match(EVENTS_PATH);
		const id = decodeURIComponent(match?.[1] ?? "");
		return Promise.resolve(Response.json(eventsByCalendar[id] ?? {}));
	});
}

async function callerWith(options: {
	fetch?: FetchLike;
	token?: string | null;
}) {
	const app = await createTestApp({
		fetch: options.fetch,
		getGoogleAccessToken: () =>
			Promise.resolve(options.token === undefined ? "token" : options.token),
	});
	return app.caller;
}

const range = {
	timeMin: "2026-11-01T00:00:00+09:00",
	timeMax: "2026-11-08T00:00:00+09:00",
};

describe("calendar.calendars", () => {
	it("lists calendars with the primary first and Google's selection as default", async () => {
		const caller = await callerWith({ fetch: googleFetch() });

		await expect(caller.calendar.calendars()).resolves.toEqual([
			{
				color: "#9fe1e7",
				id: "me@example.com",
				name: "me@example.com",
				primary: true,
				visible: true,
				writable: true,
			},
			{
				color: "#16a765",
				id: "holidays",
				name: "日本の祝日",
				primary: false,
				visible: true,
				writable: false,
			},
			{
				color: "#4285f4",
				id: "hidden",
				name: "Hidden",
				primary: false,
				visible: false,
				writable: false,
			},
		]);
	});

	it("sends the access token to Google", async () => {
		const fetchMock = googleFetch();
		const caller = await callerWith({ fetch: fetchMock, token: "abc" });

		await caller.calendar.calendars();

		expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
			headers: { Authorization: "Bearer abc" },
		});
	});

	it("reports a missing Google connection", async () => {
		const caller = await callerWith({ fetch: googleFetch(), token: null });

		await expect(caller.calendar.calendars()).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: "GOOGLE_CALENDAR_NOT_CONNECTED",
		});
	});

	it("reports a token without the calendar scope", async () => {
		const caller = await callerWith({
			fetch: googleFetch({
				status: 403,
				body: '{"error":{"status":"PERMISSION_DENIED","message":"Request had insufficient authentication scopes."}}',
			}),
		});

		await expect(caller.calendar.calendars()).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
		});
	});

	it("reports a revoked token", async () => {
		const caller = await callerWith({ fetch: googleFetch({ status: 401 }) });

		await expect(caller.calendar.calendars()).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
		});
	});

	it("surfaces other Google failures as server errors", async () => {
		const caller = await callerWith({ fetch: googleFetch({ status: 500 }) });

		await expect(caller.calendar.calendars()).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
		});
	});

	it("does not treat a rate limit as a missing connection", async () => {
		const caller = await callerWith({
			fetch: googleFetch({ status: 403, body: "rateLimitExceeded" }),
		});

		await expect(caller.calendar.calendars()).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
		});
	});
});

describe("calendar.setVisibility", () => {
	it("overrides Google's selection and can be changed again", async () => {
		const caller = await callerWith({ fetch: googleFetch() });

		await caller.calendar.setVisibility({
			calendarId: "holidays",
			visible: false,
		});
		await caller.calendar.setVisibility({
			calendarId: "hidden",
			visible: true,
		});
		await caller.calendar.setVisibility({
			calendarId: "hidden",
			visible: false,
		});
		await caller.calendar.setVisibility({
			calendarId: "hidden",
			visible: true,
		});

		const calendars = await caller.calendar.calendars();
		expect(Object.fromEntries(calendars.map((c) => [c.id, c.visible]))).toEqual(
			{ holidays: false, hidden: true, "me@example.com": true }
		);
	});
});

describe("calendar.events", () => {
	it("merges events from visible calendars and drops cancelled ones", async () => {
		const fetchMock = googleFetch();
		const caller = await callerWith({ fetch: fetchMock });

		const result = await caller.calendar.events(range);

		expect(result.calendars).toEqual([
			{
				color: "#9fe1e7",
				id: "me@example.com",
				name: "me@example.com",
				writable: true,
			},
			{ color: "#16a765", id: "holidays", name: "日本の祝日", writable: false },
		]);
		expect(result.events).toEqual([
			{
				allDay: false,
				calendarId: "me@example.com",
				color: "#d50000",
				colorId: "11",
				description: "議題",
				end: "2026-11-05T11:00:00+09:00",
				htmlLink: "https://calendar.google.com/e1",
				id: "e1",
				location: null,
				projectId: "p1",
				recurring: true,
				start: "2026-11-05T10:00:00+09:00",
				title: "打ち合わせ",
			},
			{
				allDay: true,
				calendarId: "holidays",
				color: "#16a765",
				colorId: null,
				description: null,
				end: "2026-11-04",
				htmlLink: null,
				id: "h1",
				location: null,
				projectId: null,
				recurring: false,
				start: "2026-11-03",
				title: "文化の日",
			},
		]);
		const eventUrl = new URL(String(fetchMock.mock.calls[1]?.[0]));
		expect(Object.fromEntries(eventUrl.searchParams)).toMatchObject({
			singleEvents: "true",
			orderBy: "startTime",
			timeMin: range.timeMin,
			timeMax: range.timeMax,
		});
	});

	it("rejects an inverted or overly long range", async () => {
		const caller = await callerWith({ fetch: googleFetch() });

		await expect(
			caller.calendar.events({ timeMin: range.timeMax, timeMax: range.timeMin })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			caller.calendar.events({
				timeMin: "2026-01-01T00:00:00Z",
				timeMax: "2026-06-01T00:00:00Z",
			})
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});
});

/** Answers event writes like Google does, and records what was sent. */
function writeFetch(answer: { status?: number; body?: string } = {}) {
	return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
		if (answer.status) {
			return Promise.resolve(
				new Response(answer.body ?? "", { status: answer.status })
			);
		}
		if (init?.method === "DELETE") {
			return Promise.resolve(new Response(null, { status: 204 }));
		}
		const body = JSON.parse(String(init?.body ?? "{}"));
		return Promise.resolve(
			Response.json({
				id: String(input).split("/events/")[1] ?? "new-event",
				htmlLink: "https://calendar.google.com/new",
				summary: body.summary ?? "既存",
				colorId: body.colorId ?? undefined,
				extendedProperties: body.extendedProperties,
				location: body.location,
				description: body.description,
				start: body.start ?? { dateTime: "2026-11-05T10:00:00+09:00" },
				end: body.end ?? { dateTime: "2026-11-05T11:00:00+09:00" },
			})
		);
	});
}

function sent(fetchMock: ReturnType<typeof writeFetch>, index = 0) {
	const [input, init] = fetchMock.mock.calls[index] ?? [];
	return {
		body: init?.body ? JSON.parse(String(init.body)) : undefined,
		method: init?.method,
		url: new URL(String(input)),
	};
}

const timed = {
	allDay: false as const,
	start: "2026-11-05T10:00:00+09:00",
	end: "2026-11-05T11:30:00+09:00",
	timeZone: "Asia/Tokyo",
};

describe("calendar.createEvent", () => {
	it("adds a timed event to the calendar and returns it", async () => {
		const fetchMock = writeFetch();
		const caller = await callerWith({ fetch: fetchMock });

		const event = await caller.calendar.createEvent({
			calendarId: "me@example.com",
			location: "研究室",
			title: "  ゼミ  ",
			when: timed,
		});

		const request = sent(fetchMock);
		expect(request.method).toBe("POST");
		expect(request.url.pathname).toBe(
			"/calendar/v3/calendars/me%40example.com/events"
		);
		expect(request.body).toEqual({
			description: "",
			end: {
				date: null,
				dateTime: "2026-11-05T11:30:00+09:00",
				timeZone: "Asia/Tokyo",
			},
			location: "研究室",
			start: {
				date: null,
				dateTime: "2026-11-05T10:00:00+09:00",
				timeZone: "Asia/Tokyo",
			},
			summary: "ゼミ",
		});
		expect(event).toMatchObject({
			allDay: false,
			calendarId: "me@example.com",
			id: "new-event",
			location: "研究室",
			title: "ゼミ",
		});
	});

	it("adds an all-day event with Google's exclusive end day", async () => {
		const fetchMock = writeFetch();
		const caller = await callerWith({ fetch: fetchMock });

		const event = await caller.calendar.createEvent({
			calendarId: "me@example.com",
			title: "旅行",
			when: { allDay: true, start: "2026-11-05", end: "2026-11-07" },
		});

		expect(sent(fetchMock).body).toMatchObject({
			end: { date: "2026-11-07", dateTime: null },
			start: { date: "2026-11-05", dateTime: null },
		});
		expect(event).toMatchObject({
			allDay: true,
			end: "2026-11-07",
			start: "2026-11-05",
		});
	});

	it("refuses an end before the start, a bad time zone and an empty title", async () => {
		const fetchMock = writeFetch();
		const caller = await callerWith({ fetch: fetchMock });
		const base = { calendarId: "me@example.com", title: "x" };

		await expect(
			caller.calendar.createEvent({
				...base,
				when: { ...timed, start: timed.end, end: timed.start },
			})
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			caller.calendar.createEvent({
				...base,
				when: { allDay: true, start: "2026-11-05", end: "2026-11-05" },
			})
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			caller.calendar.createEvent({
				...base,
				when: { ...timed, timeZone: "Mars/Olympus" },
			})
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			caller.calendar.createEvent({ ...base, title: "   ", when: timed })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("reports a token granted before events could be written", async () => {
		const caller = await callerWith({
			fetch: writeFetch({
				status: 403,
				body: '{"error":{"message":"Request had insufficient authentication scopes."}}',
			}),
		});

		await expect(
			caller.calendar.createEvent({
				calendarId: "me@example.com",
				title: "x",
				when: timed,
			})
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: "GOOGLE_CALENDAR_NOT_CONNECTED",
		});
	});

	it("refuses a calendar the user may only read", async () => {
		const caller = await callerWith({
			fetch: writeFetch({
				status: 403,
				body: '{"error":{"errors":[{"domain":"calendar","reason":"requiredAccessLevel"}],"code":403}}',
			}),
		});

		await expect(
			caller.calendar.createEvent({
				calendarId: "holidays",
				title: "x",
				when: timed,
			})
		).rejects.toMatchObject({ code: "FORBIDDEN" });
	});
});

describe("calendar event color and project", () => {
	async function withProject(fetchMock: FetchLike) {
		const app = await createTestApp({
			fetch: fetchMock,
			getGoogleAccessToken: () => Promise.resolve("token"),
		});
		const project = await app.caller.project.create({ name: "研究" });
		const other = await (await app.callerFor(OTHER_USER)).project.create({
			name: "他人",
		});
		return { caller: app.caller, other, project };
	}

	it("writes a color, a project and a repeat on a new event", async () => {
		const fetchMock = writeFetch();
		const { caller, project } = await withProject(fetchMock);

		const event = await caller.calendar.createEvent({
			calendarId: "me@example.com",
			colorId: "5",
			projectId: project.id,
			repeat: "weekdays",
			title: "朝会",
			when: timed,
		});

		expect(sent(fetchMock).body).toMatchObject({
			colorId: "5",
			extendedProperties: { private: { mineProjectId: project.id } },
			recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
		});
		expect(event).toMatchObject({
			color: "#f6bf26",
			colorId: "5",
			projectId: project.id,
		});
	});

	it("clears the color and the project of an event", async () => {
		const fetchMock = writeFetch();
		const { caller } = await withProject(fetchMock);

		const event = await caller.calendar.updateEvent({
			calendarId: "me@example.com",
			colorId: null,
			eventId: "e1",
			projectId: null,
		});

		expect(sent(fetchMock).body).toEqual({
			colorId: null,
			extendedProperties: { private: { mineProjectId: "" } },
		});
		expect(event).toMatchObject({ colorId: null, projectId: null });
	});

	it("refuses another user's project before writing to Google", async () => {
		const fetchMock = writeFetch();
		const { caller, other } = await withProject(fetchMock);

		await expect(
			caller.calendar.updateEvent({
				calendarId: "me@example.com",
				eventId: "e1",
				projectId: other.id,
			})
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			caller.calendar.createEvent({
				calendarId: "me@example.com",
				projectId: other.id,
				title: "x",
				when: timed,
			})
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			caller.calendar.createEvent({
				calendarId: "me@example.com",
				colorId: "12" as "1",
				title: "x",
				when: timed,
			})
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("calendar.places", () => {
	const answer = {
		suggestions: [
			{
				placePrediction: {
					placeId: "ChIJ1",
					structuredFormat: {
						mainText: { text: "東京駅" },
						secondaryText: { text: "日本、東京都千代田区丸の内１丁目" },
					},
					text: { text: "日本、東京都千代田区丸の内１丁目 東京駅" },
				},
			},
			{ queryPrediction: { text: { text: "東京 カフェ" } } },
			{
				placePrediction: {
					placeId: "ChIJ2",
					structuredFormat: { mainText: { text: "東京都" } },
				},
			},
		],
	};

	it("says suggestions are unavailable without a Maps key", async () => {
		const fetchMock = vi.fn();
		const app = await createTestApp({ fetch: fetchMock });

		await expect(
			app.caller.calendar.places({ query: "東京駅" })
		).resolves.toEqual({ available: false, places: [] });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("asks Places for Japanese suggestions with the server's key", async () => {
		const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
			Promise.resolve(Response.json(answer))
		);
		const app = await createTestApp({ fetch: fetchMock, mapsApiKey: "key" });

		const result = await app.caller.calendar.places({
			query: "東京",
			sessionToken: "s1",
		});

		expect(result).toEqual({
			available: true,
			places: [
				{
					address: "日本、東京都千代田区丸の内１丁目",
					id: "ChIJ1",
					name: "東京駅",
					text: "東京駅, 日本、東京都千代田区丸の内１丁目",
				},
				{ address: "", id: "ChIJ2", name: "東京都", text: "東京都" },
			],
		});
		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(String(url)).toBe(
			"https://places.googleapis.com/v1/places:autocomplete"
		);
		expect(new Headers(init?.headers).get("X-Goog-Api-Key")).toBe("key");
		expect(JSON.parse(String(init?.body))).toEqual({
			input: "東京",
			languageCode: "ja",
			regionCode: "jp",
			sessionToken: "s1",
		});
	});

	it("waits for two characters and reports a failing Places API", async () => {
		const fetchMock = vi.fn(() =>
			Promise.resolve(new Response("denied", { status: 403 }))
		);
		const app = await createTestApp({ fetch: fetchMock, mapsApiKey: "key" });

		await expect(app.caller.calendar.places({ query: "東" })).resolves.toEqual({
			available: true,
			places: [],
		});
		await expect(
			app.caller.calendar.places({ query: "東京" })
		).rejects.toMatchObject({ code: "BAD_GATEWAY" });
	});
});

describe("calendar.updateEvent", () => {
	it("patches only the fields it is given", async () => {
		const fetchMock = writeFetch();
		const caller = await callerWith({ fetch: fetchMock });

		const event = await caller.calendar.updateEvent({
			calendarId: "me@example.com",
			eventId: "e1_20261105",
			when: { allDay: true, start: "2026-11-06", end: "2026-11-07" },
		});

		const request = sent(fetchMock);
		expect(request.method).toBe("PATCH");
		expect(request.url.pathname).toBe(
			"/calendar/v3/calendars/me%40example.com/events/e1_20261105"
		);
		expect(request.body).toEqual({
			end: { date: "2026-11-07", dateTime: null },
			start: { date: "2026-11-06", dateTime: null },
		});
		expect(event).toMatchObject({ allDay: true, id: "e1_20261105" });
	});

	it("clears the location and the description when sent null", async () => {
		const fetchMock = writeFetch();
		const caller = await callerWith({ fetch: fetchMock });

		await caller.calendar.updateEvent({
			calendarId: "me@example.com",
			description: null,
			eventId: "e1",
			location: null,
			title: "新しい名前",
		});

		expect(sent(fetchMock).body).toEqual({
			description: "",
			location: "",
			summary: "新しい名前",
		});
	});

	it("reports an event that no longer exists", async () => {
		const caller = await callerWith({ fetch: writeFetch({ status: 404 }) });

		await expect(
			caller.calendar.updateEvent({
				calendarId: "me@example.com",
				eventId: "gone",
				title: "x",
			})
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("calendar.deleteEvent", () => {
	it("deletes the event", async () => {
		const fetchMock = writeFetch();
		const caller = await callerWith({ fetch: fetchMock });

		await expect(
			caller.calendar.deleteEvent({
				calendarId: "me@example.com",
				eventId: "e1",
			})
		).resolves.toEqual({ calendarId: "me@example.com", eventId: "e1" });
		expect(sent(fetchMock)).toMatchObject({ method: "DELETE" });
	});

	it("treats an event Google already deleted as not found", async () => {
		const caller = await callerWith({ fetch: writeFetch({ status: 410 }) });

		await expect(
			caller.calendar.deleteEvent({
				calendarId: "me@example.com",
				eventId: "e1",
			})
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});
});

describe("calendar.recentEvents", () => {
	it("offers each title once, most used first, as it was last entered", async () => {
		const items = [
			{
				id: "a1",
				summary: "ゼミ",
				location: "講義室 A",
				start: { dateTime: "2026-10-01T10:00:00+09:00" },
				end: { dateTime: "2026-10-01T11:00:00+09:00" },
			},
			{
				id: "a2",
				summary: "ゼミ ",
				location: "講義室 B",
				colorId: "2",
				extendedProperties: { private: { mineProjectId: "p1" } },
				start: { dateTime: "2026-10-08T10:00:00+09:00" },
				end: { dateTime: "2026-10-08T11:30:00+09:00" },
			},
			{
				id: "b1",
				summary: "歯医者",
				start: { dateTime: "2026-11-01T15:00:00+09:00" },
				end: { dateTime: "2026-11-01T15:30:00+09:00" },
			},
			{
				id: "c1",
				summary: "",
				start: { date: "2026-11-02" },
				end: { date: "2026-11-03" },
			},
			{
				id: "d1",
				summary: "旅行",
				start: { date: "2026-11-20" },
				end: { date: "2026-11-22" },
			},
		];
		const fetchMock = vi.fn((input: RequestInfo | URL) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/users/me/calendarList")) {
				return Promise.resolve(Response.json(calendarList));
			}
			// Only the calendar the user can write to is read.
			return Promise.resolve(
				Response.json(
					url.pathname.includes("me%40example.com") ? { items } : {}
				)
			);
		});
		const app = await createTestApp({
			fetch: fetchMock,
			getGoogleAccessToken: () => Promise.resolve("token"),
			now: Date.parse("2026-11-10T12:00:00+09:00"),
		});

		const recent = await app.caller.calendar.recentEvents();

		expect(recent).toEqual([
			{
				allDay: false,
				colorId: "2",
				count: 2,
				location: "講義室 B",
				minutes: 90,
				projectId: "p1",
				title: "ゼミ",
			},
			{
				allDay: true,
				colorId: null,
				count: 1,
				location: null,
				minutes: null,
				projectId: null,
				title: "旅行",
			},
			{
				allDay: false,
				colorId: null,
				count: 1,
				location: null,
				minutes: 30,
				projectId: null,
				title: "歯医者",
			},
		]);
		const eventCalls = fetchMock.mock.calls
			.map(([input]) => new URL(String(input)))
			.filter((url) => url.pathname.endsWith("/events"));
		expect(eventCalls.map((url) => url.pathname)).toEqual([
			"/calendar/v3/calendars/me%40example.com/events",
		]);
		expect(eventCalls[0]?.searchParams.get("timeMin")).toBe(
			"2026-05-11T03:00:00.000Z"
		);
	});
});
