/**
 * Google Calendar's event colors as it draws them today, with the names its
 * Japanese interface uses. The API's /colors endpoint still serves the
 * older, paler palette. Pure data: the web app imports it for its picker.
 */
export const EVENT_COLORS = {
	"1": { hex: "#7986cb", name: "ラベンダー" },
	"2": { hex: "#33b679", name: "セージ" },
	"3": { hex: "#8e24aa", name: "ブドウ" },
	"4": { hex: "#e67c73", name: "フラミンゴ" },
	"5": { hex: "#f6bf26", name: "バナナ" },
	"6": { hex: "#f4511e", name: "ミカン" },
	"7": { hex: "#039be5", name: "ピーコック" },
	"8": { hex: "#616161", name: "グラファイト" },
	"9": { hex: "#3f51b5", name: "ブルーベリー" },
	"10": { hex: "#0b8043", name: "バジル" },
	"11": { hex: "#d50000", name: "トマト" },
} as const;

export type EventColorId = keyof typeof EVENT_COLORS;

export const EVENT_COLOR_IDS = Object.keys(EVENT_COLORS) as [
	EventColorId,
	...EventColorId[],
];

/** Google Calendar's order in its color menu, warm to cool. */
export const EVENT_COLOR_ORDER: EventColorId[] = [
	"11",
	"4",
	"6",
	"5",
	"2",
	"10",
	"7",
	"9",
	"1",
	"3",
	"8",
];

/**
 * The Google color nearest each project hue, so an event tied to a project
 * looks the same in Mine and in Google Calendar.
 */
export const PROJECT_EVENT_COLOR: Record<
	"chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5",
	EventColorId
> = {
	"chart-1": "9",
	"chart-2": "10",
	"chart-3": "5",
	"chart-4": "11",
	"chart-5": "3",
};

export function isEventColorId(value: unknown): value is EventColorId {
	return typeof value === "string" && Object.hasOwn(EVENT_COLORS, value);
}
