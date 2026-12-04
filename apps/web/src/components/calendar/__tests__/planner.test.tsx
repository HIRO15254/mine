import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { signInSocial } = vi.hoisted(() => ({
	signInSocial: vi.fn(() => Promise.resolve({ error: null })),
}));
vi.mock("@/lib/auth-client", () => ({
	authClient: { signIn: { social: signInSocial } },
}));
vi.mock("@/lib/trpc", () => import("../../../__tests__/test-api"));

import {
	addDays,
	type DisplayEvent,
	monthGridDays,
	startOfWeek,
} from "@/lib/calendar-time";
import { freezeNow, NOW } from "../../../__tests__/clock";
import { renderWithQuery, useDesktopLayout } from "../../../__tests__/render";
import { api } from "../../../__tests__/test-api";
import { useEventEditor } from "../event-editor";
import { CalendarPlanner, type CalendarView } from "../planner";

const TODAY = new Date(NOW);
const WEEK = Array.from({ length: 7 }, (_, index) =>
	addDays(startOfWeek(TODAY), index)
);
const MONTH = new Date(2026, 10, 1);
const HOUR_PX = 48;
const MINUTE = 60_000;
const MEETING = /研究室ミーティング/;
const TOKYO_STATION = /東京駅/;
const REPORT = /レポート提出/;
const SLIDES = /資料作成/;
const SHORTHAND_SUMMARY = /保存すると 11月11日.*13:00–14:30・#研究/;
const REGULAR_MEETING = /定例 10:00/;
const BADMINTON = /バドミントン/;
const TWO_AND_A_HALF_HOURS = /2時間30分/;

const calendar = {
	color: "#4593f8",
	id: "primary",
	name: "マイカレンダー",
	primary: true,
	visible: true,
	writable: true,
};

const meeting: DisplayEvent = {
	allDay: false,
	calendarId: "primary",
	color: "#4593f8",
	description: null,
	end: "2026-11-11T11:00:00+09:00",
	htmlLink: "https://calendar.google.com/meeting",
	id: "meeting",
	location: null,
	colorId: null,
	projectId: null,
	recurring: false,
	start: "2026-11-11T10:00:00+09:00",
	title: "研究室ミーティング",
};

function stubGoogle(events = [meeting]) {
	api.stub("calendar.calendars", () => [calendar]);
	api.stub("calendar.events", () => ({ calendars: [calendar], events }));
}

function Planner({
	onPickDay = () => undefined,
	view = "week",
}: {
	onPickDay?: (day: Date) => void;
	view?: CalendarView;
}) {
	const eventEditor = useEventEditor();
	return (
		<>
			<CalendarPlanner
				days={view === "month" ? monthGridDays(MONTH) : WEEK}
				eventEditor={eventEditor}
				month={view === "month" ? MONTH : null}
				onPickDay={onPickDay}
				today={TODAY}
				view={view}
			/>
			{eventEditor.editor}
			<Toaster />
		</>
	);
}

/** The 元に戻す of one toast: toasts of earlier tests can still be on screen. */
async function undoIn(message: string) {
	const toast = (await screen.findByText(message)).closest("li");
	return within(toast as HTMLElement).getByRole("button", { name: "元に戻す" });
}

const iso = (local: string) => new Date(Date.parse(local)).toISOString();

/** A mouse drag on an element, from one height to another (jsdom puts every box at 0). */
function mouseDrag(target: Element, fromY: number, toY: number) {
	const mouse = { button: 0, pointerId: 1, pointerType: "mouse" };
	fireEvent.pointerDown(target, { ...mouse, clientY: fromY });
	fireEvent.pointerMove(target, { ...mouse, clientY: (fromY + toY) / 2 });
	fireEvent.pointerMove(target, { ...mouse, clientY: toY });
	fireEvent.pointerUp(target, { ...mouse, clientY: toY });
	fireEvent.click(target, { clientY: toY });
}

const tray = () =>
	screen.getByRole("region", { name: "時間が決まっていないタスク" });

const hourOf = () =>
	(
		document.querySelector("[data-slot=time-grid]") as HTMLElement
	).style.getPropertyValue("--hour");

function usePhoneLayout() {
	window.matchMedia = ((query: string) => ({
		addEventListener: () => undefined,
		addListener: () => undefined,
		matches: false,
		media: query,
		removeEventListener: () => undefined,
		removeListener: () => undefined,
	})) as unknown as typeof window.matchMedia;
}

beforeEach(async () => {
	await api.reset();
	freezeNow();
	useDesktopLayout();
	window.localStorage.clear();
});

describe("the tray", () => {
	it("keeps a task with a time on another week, which the grid does not show", async () => {
		await api.caller.task.create({
			scheduledDate: "2026-11-20",
			scheduledTime: "10:00",
			title: "来週の10時にやる",
		});
		stubGoogle([]);
		renderWithQuery(<Planner />);

		await userEvent.click(await within(tray()).findByText("すべて"));

		expect(await within(tray()).findByText("来週の10時にやる")).toBeVisible();
	});

	it("lists the tasks of the week on screen until every task is asked for", async () => {
		await api.caller.task.create({
			deadline: "2026-11-13",
			title: "今週締め切り",
		});
		await api.caller.task.create({
			deadline: "2026-12-20",
			title: "来月締め切り",
		});
		await api.caller.task.create({
			scheduledDate: "2026-11-12",
			title: "木曜にやる",
		});
		stubGoogle([]);
		renderWithQuery(<Planner />);

		expect(await within(tray()).findByText("今週締め切り")).toBeVisible();
		expect(within(tray()).queryByText("来月締め切り")).not.toBeInTheDocument();
		// Planned for a day on screen: in that day's 終日 row, not the tray.
		expect(within(tray()).queryByText("木曜にやる")).not.toBeInTheDocument();
		expect(screen.getByText("木曜にやる")).toBeVisible();

		await userEvent.click(within(tray()).getByText("すべて"));

		expect(await within(tray()).findByText("来月締め切り")).toBeVisible();
	});

	it("names the month in the month view", async () => {
		await api.caller.task.create({
			deadline: "2026-11-28",
			title: "月末締め切り",
		});
		stubGoogle([]);
		renderWithQuery(<Planner view="month" />);

		expect(await within(tray()).findByText("月末締め切り")).toBeVisible();
		expect(within(tray()).getByText("この月")).toBeVisible();
	});
});

describe("events", () => {
	it("adds an event at the half hour clicked on the empty grid", async () => {
		stubGoogle([]);
		api.stub("calendar.createEvent", (input) => ({
			...meeting,
			id: "new",
			title: input.title,
		}));
		renderWithQuery(<Planner />);

		fireEvent.click(
			await screen.findByRole("button", { name: "11月10日(火)に予定を追加" }),
			// 13:37 on the grid, which starts the event at 13:30.
			{ clientY: HOUR_PX * 13 + 30 }
		);
		await userEvent.type(await screen.findByLabelText("タイトル"), "面談");
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() =>
			expect(api.calls("calendar.createEvent")).toEqual([
				{
					calendarId: "primary",
					colorId: null,
					description: null,
					location: null,
					projectId: null,
					repeat: null,
					title: "面談",
					when: {
						allDay: false,
						end: new Date(
							Date.parse("2026-11-10T14:30:00+09:00")
						).toISOString(),
						start: new Date(
							Date.parse("2026-11-10T13:30:00+09:00")
						).toISOString(),
						timeZone: expect.any(String),
					},
				},
			])
		);
	});

	it("adds an event over the time dragged out on the empty grid", async () => {
		stubGoogle([]);
		api.stub("calendar.createEvent", (input) => ({
			...meeting,
			id: "new",
			title: input.title,
		}));
		renderWithQuery(<Planner />);

		const grid = await screen.findByRole("button", {
			name: "11月10日(火)に予定を追加",
		});
		// From 13:10 down to 15:20: 13:00 to 15:30.
		mouseDrag(grid, HOUR_PX * 13 + 8, HOUR_PX * 15 + 16);
		await userEvent.type(await screen.findByLabelText("タイトル"), "実験");
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() =>
			expect(api.calls("calendar.createEvent")).toMatchObject([
				{
					title: "実験",
					when: {
						end: iso("2026-11-10T15:30:00+09:00"),
						start: iso("2026-11-10T13:00:00+09:00"),
					},
				},
			])
		);
	});

	it("changes when an event ends by dragging its bottom edge, and undoes it", async () => {
		stubGoogle();
		api.stub("calendar.updateEvent", (input) => ({
			...meeting,
			end: input.when?.end ?? meeting.end,
			start: input.when?.start ?? meeting.start,
		}));
		renderWithQuery(<Planner />);

		const block = await screen.findByRole("button", { name: MEETING });
		const edge = block.querySelector("[data-edge=end]") as HTMLElement;
		const mouse = { button: 0, pointerId: 1, pointerType: "mouse" };
		fireEvent.pointerDown(edge, { ...mouse, clientY: 500 });
		// 45 minutes further down.
		fireEvent.pointerMove(edge, { ...mouse, clientY: 500 + HOUR_PX * 0.75 });
		expect(block).toHaveTextContent("10:00 – 11:45");
		fireEvent.pointerUp(edge, { ...mouse, clientY: 500 + HOUR_PX * 0.75 });
		fireEvent.click(edge);

		await waitFor(() =>
			expect(api.calls("calendar.updateEvent")).toEqual([
				{
					calendarId: "primary",
					eventId: "meeting",
					when: {
						allDay: false,
						end: iso("2026-11-11T11:45:00+09:00"),
						start: meeting.start,
						timeZone: expect.any(String),
					},
				},
			])
		);
		// The edge is not a click on the event: no editor opened.
		expect(screen.queryByLabelText("タイトル")).not.toBeInTheDocument();

		await userEvent.click(await undoIn("予定の時間を変更しました"));
		await waitFor(() =>
			expect(api.calls("calendar.updateEvent")[1]).toMatchObject({
				when: { end: meeting.end, start: meeting.start },
			})
		);
	});

	it("gives an event a project, which brings its color", async () => {
		const project = await api.caller.project.create({
			color: "chart-2",
			name: "研究",
		});
		stubGoogle();
		api.stub("calendar.updateEvent", () => meeting);
		renderWithQuery(<Planner />);

		await userEvent.click(await screen.findByRole("button", { name: MEETING }));
		await userEvent.selectOptions(
			await screen.findByLabelText("プロジェクト"),
			project.id
		);
		expect(screen.getByRole("button", { name: "バジル" })).toHaveAttribute(
			"aria-pressed",
			"true"
		);
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() =>
			expect(api.calls("calendar.updateEvent")).toMatchObject([
				{ colorId: "10", projectId: project.id },
			])
		);
	});

	it("keeps a color picked by hand when the project changes, and repeats a new event", async () => {
		const project = await api.caller.project.create({ name: "大学" });
		stubGoogle([]);
		api.stub("calendar.createEvent", () => meeting);
		renderWithQuery(<Planner />);

		fireEvent.click(
			await screen.findByRole("button", { name: "11月10日(火)に予定を追加" }),
			{ clientY: HOUR_PX * 9 }
		);
		await userEvent.type(await screen.findByLabelText("タイトル"), "ゼミ");
		await userEvent.click(screen.getByRole("button", { name: "トマト" }));
		await userEvent.selectOptions(
			screen.getByLabelText("プロジェクト"),
			project.id
		);
		await userEvent.selectOptions(
			screen.getByLabelText("繰り返し"),
			"毎週火曜日"
		);
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() =>
			expect(api.calls("calendar.createEvent")).toMatchObject([
				{ colorId: "11", projectId: project.id, repeat: "weekly" },
			])
		);
	});

	it("offers places from Google Maps for the location", async () => {
		stubGoogle();
		api.stub("calendar.places", ({ query }) => ({
			available: true,
			places:
				query.length >= 2
					? [
							{
								address: "日本、東京都千代田区丸の内１丁目",
								id: "p1",
								name: "東京駅",
								text: "東京駅, 日本、東京都千代田区丸の内１丁目",
							},
						]
					: [],
		}));
		api.stub("calendar.updateEvent", () => meeting);
		renderWithQuery(<Planner />);

		await userEvent.click(await screen.findByRole("button", { name: MEETING }));
		await userEvent.type(await screen.findByLabelText("場所"), "東京");
		await userEvent.click(
			await screen.findByRole("option", { name: TOKYO_STATION })
		);

		expect(screen.getByLabelText("場所")).toHaveValue(
			"東京駅, 日本、東京都千代田区丸の内１丁目"
		);
		expect(screen.getByRole("link", { name: "地図で開く" })).toHaveAttribute(
			"href",
			expect.stringContaining("google.com/maps/search/?api=1&query=")
		);
		await userEvent.click(screen.getByRole("button", { name: "保存" }));
		await waitFor(() =>
			expect(api.calls("calendar.updateEvent")).toMatchObject([
				{ location: "東京駅, 日本、東京都千代田区丸の内１丁目" },
			])
		);
	});

	it("reads the shorthand typed in a new event's title", async () => {
		const project = await api.caller.project.create({
			color: "chart-2",
			name: "研究",
		});
		stubGoogle([]);
		api.stub("calendar.createEvent", () => meeting);
		renderWithQuery(<Planner />);

		fireEvent.click(
			await screen.findByRole("button", { name: "11月10日(火)に予定を追加" }),
			{ clientY: HOUR_PX * 9 }
		);
		await userEvent.type(
			await screen.findByLabelText("タイトル"),
			"輪講 明日 13:00-14:30 #研究"
		);
		expect(screen.getByText(SHORTHAND_SUMMARY)).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() =>
			expect(api.calls("calendar.createEvent")).toMatchObject([
				{
					colorId: "10",
					projectId: project.id,
					title: "輪講",
					when: {
						end: iso("2026-11-11T14:30:00+09:00"),
						start: iso("2026-11-11T13:00:00+09:00"),
					},
				},
			])
		);
	});

	it("leaves an event's own title alone until it is changed", async () => {
		stubGoogle([{ ...meeting, title: "定例 10:00" }]);
		api.stub("calendar.updateEvent", () => meeting);
		renderWithQuery(<Planner />);

		await userEvent.click(
			await screen.findByRole("button", { name: REGULAR_MEETING })
		);
		await userEvent.type(await screen.findByLabelText("場所"), "会議室");
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() =>
			expect(api.calls("calendar.updateEvent")).toMatchObject([
				{ title: "定例 10:00", when: { start: iso(meeting.start) } },
			])
		);
	});

	it("offers titles entered before, which bring their place, color and length", async () => {
		stubGoogle([]);
		api.stub("calendar.recentEvents", () => [
			{
				allDay: false,
				colorId: "7",
				count: 4,
				location: "体育館",
				minutes: 90,
				projectId: null,
				title: "バドミントン",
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
		api.stub("calendar.createEvent", () => meeting);
		renderWithQuery(<Planner />);

		fireEvent.click(
			await screen.findByRole("button", { name: "11月10日(火)に予定を追加" }),
			{ clientY: HOUR_PX * 18 }
		);
		await userEvent.type(await screen.findByLabelText("タイトル"), "バド");
		await userEvent.click(
			await screen.findByRole("option", { name: BADMINTON })
		);

		expect(screen.getByLabelText("タイトル")).toHaveValue("バドミントン");
		expect(screen.getByLabelText("場所")).toHaveValue("体育館");
		await userEvent.click(screen.getByRole("button", { name: "保存" }));
		await waitFor(() =>
			expect(api.calls("calendar.createEvent")).toMatchObject([
				{
					colorId: "7",
					location: "体育館",
					title: "バドミントン",
					when: {
						end: iso("2026-11-10T19:30:00+09:00"),
						start: iso("2026-11-10T18:00:00+09:00"),
					},
				},
			])
		);
	});

	it("copies an event into a new one", async () => {
		stubGoogle([{ ...meeting, colorId: "5", location: "研究室" }]);
		api.stub("calendar.createEvent", () => meeting);
		renderWithQuery(<Planner />);

		await userEvent.click(await screen.findByRole("button", { name: MEETING }));
		await userEvent.click(await screen.findByRole("button", { name: "複製" }));
		expect(
			await screen.findByRole("dialog", { name: "予定を追加" })
		).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() =>
			expect(api.calls("calendar.createEvent")).toMatchObject([
				{
					colorId: "5",
					location: "研究室",
					title: "研究室ミーティング",
					when: { start: iso(meeting.start) },
				},
			])
		);
	});

	it("deletes an event and brings it back with the undo", async () => {
		stubGoogle([{ ...meeting, colorId: "5" }]);
		api.stub("calendar.deleteEvent", (input) => input);
		api.stub("calendar.createEvent", () => meeting);
		renderWithQuery(<Planner />);

		await userEvent.click(await screen.findByRole("button", { name: MEETING }));
		await userEvent.click(await screen.findByRole("button", { name: "削除" }));
		await userEvent.click(
			screen.getByRole("button", { name: "もう一度押して削除" })
		);
		await userEvent.click(await undoIn("予定を削除しました"));

		await waitFor(() =>
			expect(api.calls("calendar.createEvent")).toMatchObject([
				{
					calendarId: "primary",
					colorId: "5",
					title: "研究室ミーティング",
					when: { end: meeting.end, start: meeting.start },
				},
			])
		);
	});

	it("changes an event of a calendar the person can edit", async () => {
		stubGoogle();
		api.stub("calendar.updateEvent", (input) => ({
			...meeting,
			title: input.title ?? meeting.title,
		}));
		renderWithQuery(<Planner />);

		await userEvent.click(await screen.findByRole("button", { name: MEETING }));
		const title = await screen.findByLabelText("タイトル");
		expect(screen.getByRole("link", { name: "Google で開く" })).toHaveAttribute(
			"href",
			meeting.htmlLink
		);
		await userEvent.clear(title);
		await userEvent.type(title, "研究室ミーティング（延長）");
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() =>
			expect(api.calls("calendar.updateEvent")).toMatchObject([
				{
					calendarId: "primary",
					eventId: "meeting",
					title: "研究室ミーティング（延長）",
				},
			])
		);
	});

	it("opens an event of a read-only calendar in Google instead", async () => {
		api.stub("calendar.calendars", () => [{ ...calendar, writable: false }]);
		api.stub("calendar.events", () => ({
			calendars: [{ ...calendar, writable: false }],
			events: [meeting],
		}));
		renderWithQuery(<Planner />);

		const link = await screen.findByRole("link", {
			name: MEETING,
		});
		expect(link).toHaveAttribute("href", meeting.htmlLink);
	});

	it("says how to fix a token from before events could be written", async () => {
		stubGoogle([]);
		api.stub("calendar.createEvent", () => {
			throw new Error("GOOGLE_CALENDAR_NOT_CONNECTED");
		});
		renderWithQuery(<Planner />);

		fireEvent.click(
			await screen.findByRole("button", {
				name: "11月10日(火)に終日の予定を追加",
			})
		);
		await userEvent.type(await screen.findByLabelText("タイトル"), "旅行");
		await userEvent.click(screen.getByRole("button", { name: "保存" }));

		expect(
			await screen.findByText(
				"予定を編集するには、Google カレンダーとの連携をやり直してください"
			)
		).toBeVisible();
		await userEvent.click(screen.getByRole("button", { name: "連携し直す" }));
		expect(signInSocial).toHaveBeenCalledWith(
			expect.objectContaining({ provider: "google" })
		);
	});
});

describe("tasks on the grid", () => {
	it("keeps a done task where it was planned, struck through", async () => {
		const task = await api.caller.task.create({
			scheduledDate: "2026-11-11",
			scheduledTime: "15:00",
			title: "レポート提出",
		});
		await api.caller.task.complete({ id: task.id, today: "2026-11-11" });
		stubGoogle([]);
		renderWithQuery(<Planner />);

		const done = await screen.findByRole("button", { name: REPORT });
		expect(done).toHaveAttribute("data-done", "true");
		expect(done).toHaveTextContent("15:00–15:30");

		await userEvent.click(done);
		expect(await screen.findByDisplayValue("レポート提出")).toBeVisible();
	});

	it("sets a timed task's estimate by dragging its bottom edge", async () => {
		const task = await api.caller.task.create({
			scheduledDate: "2026-11-11",
			scheduledTime: "15:00",
			title: "資料作成",
		});
		stubGoogle([]);
		renderWithQuery(<Planner />);

		const block = await screen.findByRole("button", { name: SLIDES });
		const edge = block.querySelector("[data-edge=end]") as HTMLElement;
		const mouse = { button: 0, pointerId: 1, pointerType: "mouse" };
		fireEvent.pointerDown(edge, { ...mouse, clientY: 0 });
		fireEvent.pointerMove(edge, { ...mouse, clientY: HOUR_PX });
		fireEvent.pointerUp(edge, { ...mouse, clientY: HOUR_PX });

		await waitFor(async () =>
			expect(
				(await api.caller.task.list({ today: "2026-11-11", view: "open" }))[0]
			).toMatchObject({ estimateMinutes: 90, id: task.id })
		);
	});
});

describe("the time rail", () => {
	it("shows what was recorded when its line is tapped", async () => {
		const project = await api.caller.project.create({
			color: "chart-2",
			name: "研究",
		});
		await api.caller.time.create({
			description: "実験データの整理",
			endedAt: NOW - 120 * MINUTE,
			projectId: project.id,
			startedAt: NOW - 270 * MINUTE,
		});
		stubGoogle([]);
		renderWithQuery(<Planner />);

		await userEvent.click(
			await screen.findByRole("button", {
				name: "実験データの整理 09:50–12:20",
			})
		);

		const card = screen.getByRole("dialog", { name: "時間の記録" });
		expect(within(card).getByText("研究")).toBeVisible();
		expect(within(card).getByText(TWO_AND_A_HALF_HOURS)).toBeVisible();
		// The hours are their own stack, so the rail cannot rise above the
		// sticky day and 終日 rows or the page header.
		expect(card.closest("[data-slot=time-grid-hours]")).toHaveClass("isolate");
	});
});

describe("the time scale", () => {
	it("zooms the hours with its buttons and keeps the scale for the next visit", async () => {
		stubGoogle([]);
		const first = renderWithQuery(<Planner />);
		expect(hourOf()).toBe(`${HOUR_PX}px`);

		await userEvent.click(
			screen.getByRole("button", { name: "時間の縮尺を拡大" })
		);
		expect(hourOf()).toBe("56px");
		first.unmount();

		renderWithQuery(<Planner />);
		expect(hourOf()).toBe("56px");
	});

	it("zooms out only until the whole day fits on the screen", async () => {
		// A 720px window with nothing sticky measured above the hours: 30px an hour.
		const scroller = document.scrollingElement ?? document.body;
		Object.defineProperty(scroller, "clientHeight", {
			configurable: true,
			value: 720,
		});
		try {
			stubGoogle([]);
			renderWithQuery(<Planner />);
			const zoomOut = screen.getByRole("button", { name: "時間の縮尺を縮小" });

			for (let step = 0; step < 3; step += 1) {
				await userEvent.click(zoomOut);
			}
			expect(hourOf()).toBe("30px");
			expect(zoomOut).toBeDisabled();
			// Saved as "the day fits", so another screen measures its own.
			expect(
				JSON.parse(window.localStorage.getItem("mine-calendar-hour") ?? "{}")
			).toEqual({ desk: "fit" });

			// Nor does the wheel go below it.
			const hours = document.querySelector(
				"[data-slot=time-grid-hours]"
			) as HTMLElement;
			fireEvent.wheel(hours, { ctrlKey: true, deltaY: 500 });
			expect(hourOf()).toBe("30px");
		} finally {
			Reflect.deleteProperty(scroller, "clientHeight");
		}
	});

	it("raises a scale saved below what fits", () => {
		window.localStorage.setItem(
			"mine-calendar-hour",
			JSON.stringify({ desk: 12 })
		);
		stubGoogle([]);
		renderWithQuery(<Planner />);

		// jsdom measures nothing, so the floor before measuring applies.
		expect(hourOf()).toBe("24px");
	});

	it("zooms with ctrl and the wheel", () => {
		stubGoogle([]);
		renderWithQuery(<Planner />);
		const hours = document.querySelector(
			"[data-slot=time-grid-hours]"
		) as HTMLElement;

		fireEvent.wheel(hours, { ctrlKey: true, deltaY: -50 });

		expect(Number.parseFloat(hourOf())).toBeGreaterThan(HOUR_PX);
	});
});

describe("the editors", () => {
	it("keeps the task and the record editors apart", async () => {
		const error = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		stubGoogle([]);
		renderWithQuery(<Planner />);
		await screen.findByRole("region", { name: "時間が決まっていないタスク" });

		const duplicateKeys = error.mock.calls.filter((call) =>
			String(call[0]).includes("same key")
		);
		error.mockRestore();
		expect(duplicateKeys).toEqual([]);
	});
});

describe("the phone's week", () => {
	it("keeps the day picker and the tray still while the hours scroll", () => {
		usePhoneLayout();
		stubGoogle([]);
		renderWithQuery(<Planner />);

		// Only the hours scroll; the day picker and the tray sit outside them.
		const strip = document.querySelector("[data-slot=planner-top]");
		const grid = document.querySelector("[data-slot=time-grid]");
		expect(grid).toHaveClass("overflow-y-auto");
		expect(grid).not.toContainElement(strip as HTMLElement);
		expect(within(strip as HTMLElement).getByRole("tablist")).toBeVisible();
		expect(strip).toContainElement(tray());
	});
});

describe("the month view", () => {
	it("shows each day's events and opens a day's week", async () => {
		stubGoogle();
		const onPickDay = vi.fn();
		renderWithQuery(<Planner onPickDay={onPickDay} view="month" />);

		expect(await screen.findByRole("button", { name: MEETING })).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", { name: "11月20日(金)の週を開く" })
		);

		expect(onPickDay).toHaveBeenCalledWith(new Date(2026, 10, 20));
	});
});
