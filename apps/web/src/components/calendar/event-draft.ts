import {
	type EventColorId,
	PROJECT_EVENT_COLOR,
} from "@mine/api/google/colors";
import type { RouterInputs } from "@mine/api/routers/index";

import {
	addDays,
	type DisplayEvent,
	dayKey,
	formatClock,
	parseDayKey,
	startOfDay,
} from "@/lib/calendar-time";
import { formatTime } from "@/lib/day-grid";
import type { EventEntry } from "@/lib/event-entry";
import type { Project } from "@/lib/tasks";
import { combineDayAndTime } from "@/lib/time";

export type EventTiming = RouterInputs["calendar"]["createEvent"]["when"];
export type EventRepeat = NonNullable<
	RouterInputs["calendar"]["createEvent"]["repeat"]
>;

const MINUTE = 60_000;
const DAY = 86_400_000;
/** How long a new timed event lasts until the person changes it. */
export const NEW_EVENT_MINUTES = 60;
const LAST_MINUTE = 23 * 60 + 59;

export interface EventDraft {
	allDay: boolean;
	calendarId: string;
	/** Google's color id, or null for the calendar's color. */
	colorId: EventColorId | null;
	description: string;
	/** The last day, inclusive, also for all-day events. */
	endDay: string;
	endTime: string;
	location: string;
	projectId: string | null;
	/** How a new event repeats; an existing one keeps what it has. */
	repeat: EventRepeat | "none";
	startDay: string;
	startTime: string;
	title: string;
}

/**
 * Where a new event starts: the day, and the minutes when picked or dragged
 * out on the grid; or a whole draft, when an event is copied.
 */
export interface EventSeed {
	allDay: boolean;
	calendarId: string;
	copy?: EventDraft;
	day: string;
	/** The end, in minutes into the day, of a span dragged out on the grid. */
	endMinutes?: number;
	minutes?: number;
}

const shiftDay = (day: string, days: number) => {
	const date = parseDayKey(day);
	return date ? dayKey(addDays(date, days)) : day;
};

export function draftFromEvent(
	event: DisplayEvent | null,
	seed: EventSeed
): EventDraft {
	if (event) {
		const base = {
			calendarId: event.calendarId,
			colorId: event.colorId,
			description: event.description ?? "",
			location: event.location ?? "",
			projectId: event.projectId,
			repeat: "none" as const,
			title: event.title,
		};
		if (event.allDay) {
			return {
				...base,
				allDay: true,
				endDay: shiftDay(event.end, -1),
				endTime: formatTime(9 * 60 + NEW_EVENT_MINUTES),
				startDay: event.start,
				startTime: formatTime(9 * 60),
			};
		}
		const start = Date.parse(event.start);
		const end = Date.parse(event.end);
		return {
			...base,
			allDay: false,
			endDay: dayKey(new Date(end)),
			endTime: formatClock(end),
			startDay: dayKey(new Date(start)),
			startTime: formatClock(start),
		};
	}
	if (seed.copy) {
		return { ...seed.copy, calendarId: seed.calendarId, repeat: "none" };
	}
	const minutes = seed.minutes ?? 9 * 60;
	const end = seed.endMinutes ?? minutes + NEW_EVENT_MINUTES;
	// A span dragged to midnight ends at the start of the next day.
	const endsNextDay = end >= 24 * 60 && seed.endMinutes !== undefined;
	return {
		allDay: seed.allDay,
		calendarId: seed.calendarId,
		colorId: null,
		description: "",
		endDay: endsNextDay ? shiftDay(seed.day, 1) : seed.day,
		endTime: endsNextDay
			? formatTime(0)
			: formatTime(Math.min(end, LAST_MINUTE)),
		location: "",
		projectId: null,
		repeat: "none",
		startDay: seed.day,
		startTime: formatTime(minutes),
		title: "",
	};
}

/**
 * A new start, with the end moved along so the event keeps its length, as
 * calendars do when the start changes.
 */
export function moveStart(
	draft: EventDraft,
	changes: { startDay?: string; startTime?: string }
): EventDraft {
	const next = { ...draft, ...changes };
	const before = parseDayKey(draft.startDay);
	const after = parseDayKey(next.startDay);
	if (!(before && after)) {
		return next;
	}
	if (draft.allDay) {
		const days = Math.round((after.getTime() - before.getTime()) / DAY);
		return { ...next, endDay: shiftDay(draft.endDay, days) };
	}
	const oldStart = combineDayAndTime(draft.startDay, draft.startTime);
	const oldEnd = combineDayAndTime(draft.endDay, draft.endTime);
	const newStart = combineDayAndTime(next.startDay, next.startTime);
	if (oldStart === null || oldEnd === null || newStart === null) {
		return next;
	}
	const end = new Date(newStart + Math.max(oldEnd - oldStart, 0));
	return { ...next, endDay: dayKey(end), endTime: formatClock(end.getTime()) };
}

export type EventFields =
	| {
			colorId: EventColorId | null;
			description: string | null;
			error?: undefined;
			location: string | null;
			projectId: string | null;
			repeat: EventRepeat | null;
			title: string;
			when: EventTiming;
	  }
	| { error: string };

/** The fields `calendar.createEvent` and `updateEvent` take, or what is wrong. */
export function eventFields(draft: EventDraft, timeZone: string): EventFields {
	const title = draft.title.trim();
	if (!title) {
		return { error: "タイトルを入力してください" };
	}
	const rest = {
		colorId: draft.colorId,
		description: draft.description.trim() ? draft.description : null,
		location: draft.location.trim() || null,
		projectId: draft.projectId,
		repeat: draft.repeat === "none" ? null : draft.repeat,
		title,
	};
	if (draft.allDay) {
		if (!(parseDayKey(draft.startDay) && parseDayKey(draft.endDay))) {
			return { error: "日付を入力してください" };
		}
		if (draft.endDay < draft.startDay) {
			return { error: "終了日を開始日より後にしてください" };
		}
		return {
			...rest,
			when: {
				allDay: true,
				end: shiftDay(draft.endDay, 1),
				start: draft.startDay,
			},
		};
	}
	const start = combineDayAndTime(draft.startDay, draft.startTime);
	const end = combineDayAndTime(draft.endDay, draft.endTime);
	if (start === null || end === null) {
		return { error: "日時を入力してください" };
	}
	if (end <= start) {
		return { error: "終了を開始より後にしてください" };
	}
	return {
		...rest,
		when: {
			allDay: false,
			end: new Date(end).toISOString(),
			start: new Date(start).toISOString(),
			timeZone,
		},
	};
}

/** A timed event moved to `minutes` into `day`, keeping its length. */
export function movedTo(
	event: DisplayEvent,
	day: Date,
	minutes: number,
	timeZone: string
): EventTiming {
	const length = Date.parse(event.end) - Date.parse(event.start);
	const start = startOfDay(day).getTime() + minutes * MINUTE;
	return {
		allDay: false,
		end: new Date(start + length).toISOString(),
		start: new Date(start).toISOString(),
		timeZone,
	};
}

/**
 * A timed event with one edge moved to `span` on `day`; the other edge stays
 * where it is, so an event over midnight keeps its other day.
 */
export function resizedTo(
	event: DisplayEvent,
	day: Date,
	edge: "end" | "start",
	span: { end: number; start: number },
	timeZone: string
): EventTiming {
	const at = (minutes: number) =>
		new Date(startOfDay(day).getTime() + minutes * MINUTE).toISOString();
	return {
		allDay: false,
		end: edge === "end" ? at(span.end) : event.end,
		start: edge === "start" ? at(span.start) : event.start,
		timeZone,
	};
}

/** When the event happens now, to put it back after a change. */
export function timingOf(event: DisplayEvent, timeZone: string): EventTiming {
	return event.allDay
		? { allDay: true, end: event.end, start: event.start }
		: { allDay: false, end: event.end, start: event.start, timeZone };
}

/** The event moved by whole days, keeping its times. */
export function shiftedByDays(
	event: DisplayEvent,
	days: number,
	timeZone: string
): EventTiming {
	if (event.allDay) {
		return {
			allDay: true,
			end: shiftDay(event.end, days),
			start: shiftDay(event.start, days),
		};
	}
	const move = (value: string) => {
		const date = new Date(Date.parse(value));
		const moved = new Date(
			date.getFullYear(),
			date.getMonth(),
			date.getDate() + days,
			date.getHours(),
			date.getMinutes(),
			date.getSeconds()
		);
		return moved.toISOString();
	};
	return {
		allDay: false,
		end: move(event.end),
		start: move(event.start),
		timeZone,
	};
}

/** Days from one day key to another. */
export function daysBetween(from: string, to: string): number {
	const a = parseDayKey(from);
	const b = parseDayKey(to);
	return a && b ? Math.round((b.getTime() - a.getTime()) / DAY) : 0;
}

/**
 * A new project for the draft. The color follows the project, as long as
 * the person has not picked one of their own.
 */
export function withProject(
	draft: EventDraft,
	projectId: string | null,
	projects: Project[]
): EventDraft {
	const colorOf = (id: string | null) => {
		const project = projects.find((item) => item.id === id);
		return project ? PROJECT_EVENT_COLOR[project.color] : null;
	};
	const followsProject =
		draft.colorId === null || draft.colorId === colorOf(draft.projectId);
	return {
		...draft,
		colorId: followsProject ? colorOf(projectId) : draft.colorId,
		projectId,
	};
}

/**
 * The draft with what the title's shorthand names: the day and the time move
 * the event (keeping its length unless a range gives the end), the project
 * brings its color, and the title keeps only the other words.
 */
export function applyEntry(
	draft: EventDraft,
	entry: EventEntry,
	projects: Project[]
): EventDraft {
	let next: EventDraft = { ...draft, title: entry.title };
	if (entry.day) {
		next = moveStart(next, { startDay: entry.day });
	}
	if (entry.startTime) {
		next = moveStart(
			{ ...next, allDay: false },
			{ startTime: entry.startTime }
		);
	}
	if (entry.startTime && entry.endTime) {
		next = {
			...next,
			endDay:
				entry.endTime > entry.startTime
					? next.startDay
					: shiftDay(next.startDay, 1),
			endTime: entry.endTime,
		};
	}
	if (entry.projectId) {
		next = withProject(next, entry.projectId, projects);
	}
	return next;
}
