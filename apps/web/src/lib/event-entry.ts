/**
 * The shorthand of the event editor's title, the same as the task quick
 * add's where it fits an event: "#プロジェクト" and "今日/明日/明後日", plus
 * times: "10:00", "10時", "10時半", "10:00-11:30", "14時〜15時".
 */
import { addDays, dayKey, parseDayKey } from "./calendar-time";
import { formatTime } from "./day-grid";
import {
	DATE_WORDS,
	findProjectByName,
	longestName,
	type Project,
	scanEntry,
} from "./tasks";

export type EventTokenKind = "date" | "project" | "time";

export interface EventToken {
	end: number;
	kind: EventTokenKind;
	projectId?: string;
	start: number;
}

/** What the title's tokens set; each field only when a token names it. */
export interface EventEntry {
	day?: string;
	/** HH:MM, when a range gives the end. */
	endTime?: string;
	projectId?: string;
	/** HH:MM */
	startTime?: string;
	/** The title without the tokens. */
	title: string;
}

const CLOCK = String.raw`(\d{1,2})(?::(\d{2})|時(?:(\d{1,2})分|(半))?)`;
const TIME = new RegExp(`^${CLOCK}$`);
const RANGE =
	/^(\d{1,2}(?::\d{2}|時(?:\d{1,2}分|半)?)?)[-~〜～–](\d{1,2}(?::\d{2}|時(?:\d{1,2}分|半)?)?)$/;
const BARE_HOUR = /^\d{1,2}$/;

/** "10:30", "10時", "10時30分", "10時半" as minutes into the day. */
function clockMinutes(text: string): number | null {
	const match = TIME.exec(text);
	if (!match) {
		return null;
	}
	const hours = Number(match[1]);
	const minutes = match[4] ? 30 : Number(match[2] ?? match[3] ?? 0);
	if (hours > 24 || minutes > 59 || (hours === 24 && minutes > 0)) {
		return null;
	}
	return hours * 60 + minutes;
}

/**
 * A time or a range of times. In a range one side may be a bare hour
 * ("10-11時"), read like the other side.
 */
function readTime(token: string): { end?: number; start: number } | null {
	const single = clockMinutes(token);
	if (single !== null && single < 24 * 60) {
		return { start: single };
	}
	const range = RANGE.exec(token);
	if (!range) {
		return null;
	}
	const [from = "", to = ""] = [range[1], range[2]];
	if (BARE_HOUR.test(from) && BARE_HOUR.test(to)) {
		return null;
	}
	const unit = (side: string) => (side.includes(":") ? ":00" : "時");
	const start = clockMinutes(BARE_HOUR.test(from) ? from + unit(to) : from);
	const end = clockMinutes(BARE_HOUR.test(to) ? to + unit(from) : to);
	if (start === null || end === null || start >= 24 * 60) {
		return null;
	}
	return { end, start };
}

type Read =
	| { day: string; kind: "date" }
	| { kind: "project"; projectId: string }
	| { end?: number; kind: "time"; start: number };

export function readEventEntry(
	text: string,
	context: { projects: Project[]; today: string }
): { entry: EventEntry; tokens: EventToken[] } {
	const today = parseDayKey(context.today);
	const scanned = scanEntry(
		text,
		longestName({ labels: [], projects: context.projects }),
		(token): Read | null => {
			if (today && Object.hasOwn(DATE_WORDS, token)) {
				return {
					day: dayKey(addDays(today, DATE_WORDS[token] ?? 0)),
					kind: "date",
				};
			}
			if (token.startsWith("#") && token.length > 1) {
				const project = findProjectByName(context.projects, token.slice(1));
				return project ? { kind: "project", projectId: project.id } : null;
			}
			const time = readTime(token);
			return time ? { ...time, kind: "time" } : null;
		}
	);
	const entry: EventEntry = { title: scanned.title };
	const tokens: EventToken[] = [];
	for (const { end, start, value } of scanned.tokens) {
		if (value.kind === "date") {
			entry.day = value.day;
		} else if (value.kind === "project") {
			entry.projectId = value.projectId;
		} else {
			entry.startTime = formatTime(value.start);
			entry.endTime =
				value.end === undefined ? undefined : formatTime(value.end % (24 * 60));
		}
		tokens.push({
			end,
			kind: value.kind,
			projectId: value.kind === "project" ? value.projectId : undefined,
			start,
		});
	}
	return { entry, tokens };
}
