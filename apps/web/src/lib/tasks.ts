import { projectPath as pathOf } from "@mine/api/projects/tree";
import type { RouterInputs, RouterOutputs } from "@mine/api/routers/index";
import type { Recurrence } from "@mine/api/tasks/recurrence";

export type { Recurrence } from "@mine/api/tasks/recurrence";

import { addDays, dayKey, formatDayLabel, parseDayKey } from "./calendar-time";

type Outputs = RouterOutputs;
export type TaskInput = RouterInputs["task"]["create"];
export type Task = Outputs["task"]["list"][number];
/** One completed occurrence: a one-off task, or one round of a recurring one. */
export type Completion = Outputs["task"]["completions"]["items"][number];
export type Project = Outputs["project"]["list"][number];
export type Label = Outputs["label"]["list"][number];
export type ProjectColor = Project["color"];

export const PROJECT_COLORS: ProjectColor[] = [
	"chart-1",
	"chart-2",
	"chart-3",
	"chart-4",
	"chart-5",
];

/** Literal classes so Tailwind keeps them. */
export const PROJECT_COLOR_CLASS: Record<ProjectColor, string> = {
	"chart-1": "bg-chart-1",
	"chart-2": "bg-chart-2",
	"chart-3": "bg-chart-3",
	"chart-4": "bg-chart-4",
	"chart-5": "bg-chart-5",
};

export const PROJECT_COLOR_LABEL: Record<ProjectColor, string> = {
	"chart-1": "青",
	"chart-2": "緑",
	"chart-3": "琥珀",
	"chart-4": "ばら",
	"chart-5": "紫",
};

export const PRIORITY_RING: Record<number, string> = {
	1: "border-destructive text-destructive",
	2: "border-warning text-warning",
	3: "border-primary text-primary",
	4: "border-muted-foreground text-muted-foreground",
};

export function todayKey(now: Date = new Date()): string {
	return dayKey(now);
}

export type DueTone = "overdue" | "today" | "soon" | "later";

export function dueTone(day: string, today: string): DueTone {
	if (day < today) {
		return "overdue";
	}
	if (day === today) {
		return "today";
	}
	const tomorrow = parseDayKey(today);
	return tomorrow && day <= dayKey(addDays(tomorrow, 2)) ? "soon" : "later";
}

/** 今日 / 明日 / 昨日 / 11月7日(土) / 2027年1月4日(月) */
export function formatDay(day: string, today: string): string {
	const date = parseDayKey(day);
	const base = parseDayKey(today);
	if (!(date && base)) {
		return day;
	}
	const offset = Math.round((date.getTime() - base.getTime()) / 86_400_000);
	if (offset === 0) {
		return "今日";
	}
	if (offset === 1) {
		return "明日";
	}
	if (offset === -1) {
		return "昨日";
	}
	const label = formatDayLabel(date);
	return date.getFullYear() === base.getFullYear()
		? label
		: `${date.getFullYear()}年${label}`;
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const UNIT_LABEL = { day: "日", week: "週間", month: "か月" } as const;

export function formatRecurrence(rule: Recurrence): string {
	if (rule.basis === "completion") {
		return `完了から${rule.interval}${UNIT_LABEL[rule.unit]}後`;
	}
	if (rule.unit === "day") {
		return rule.interval === 1 ? "毎日" : `${rule.interval}日ごと`;
	}
	if (rule.unit === "week") {
		const prefix = rule.interval === 1 ? "毎週" : `${rule.interval}週ごと`;
		const days = [...(rule.weekdays ?? [])]
			.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
			.map((day) => WEEKDAYS[day])
			.join("・");
		return days ? `${prefix} ${days}` : prefix;
	}
	const prefix = rule.interval === 1 ? "毎月" : `${rule.interval}か月ごと`;
	return rule.dayOfMonth ? `${prefix}${rule.dayOfMonth}日` : prefix;
}

export interface QuickAddResult {
	labelIds: string[];
	priority?: number;
	projectId?: string;
	scheduledDate?: string;
	title: string;
}

const PRIORITY_TOKEN = /^[pP]([1-4])$/;
export const DATE_WORDS: Record<string, number> = {
	今日: 0,
	明日: 1,
	明後日: 2,
};

const WHITESPACE = /\s+/;

interface QuickAddContext {
	labels: Label[];
	/** The project picked from the suggestions, for a name several share. */
	preferredProjectId?: string | null;
	projects: Project[];
	today: string;
}

const lower = (value: string) => value.toLocaleLowerCase("ja");

export type QuickAddTokenKind = "date" | "label" | "priority" | "project";

/** A stretch of the entry that sets a field instead of joining the title. */
export interface QuickAddToken {
	end: number;
	kind: QuickAddTokenKind;
	/** The priority it sets, for a priority token. */
	priority?: number;
	/** The project it names, for a project token. */
	projectId?: string;
	start: number;
}

/** Applies one token to the result; null when it is plain title text. */
function applyToken(
	token: string,
	result: QuickAddResult,
	context: QuickAddContext
): QuickAddTokenKind | null {
	const priority = PRIORITY_TOKEN.exec(token);
	if (priority) {
		result.priority = Number(priority[1]);
		return "priority";
	}
	// Own keys only: `in` would also match toString, constructor and the like.
	const base = Object.hasOwn(DATE_WORDS, token)
		? parseDayKey(context.today)
		: null;
	if (base) {
		result.scheduledDate = dayKey(addDays(base, DATE_WORDS[token] ?? 0));
		return "date";
	}
	if (token.length < 2) {
		return null;
	}
	if (token.startsWith("#")) {
		const match = findProjectByName(
			context.projects,
			token.slice(1),
			context.preferredProjectId
		);
		if (!match) {
			return null;
		}
		result.projectId = match.id;
		return "project";
	}
	if (token.startsWith("@")) {
		const names = [lower(token), lower(token.slice(1))];
		const match = context.labels.find((l) => names.includes(lower(l.name)));
		if (!match) {
			return null;
		}
		if (!result.labelIds.includes(match.id)) {
			result.labelIds.push(match.id);
		}
		return "label";
	}
	return null;
}

/** The most words in one project or label name ("Side project" is two). */
export function longestName(context: {
	labels: Label[];
	projects: Project[];
}): number {
	const names = [...context.projects, ...context.labels].map(
		(item) => item.name
	);
	return Math.max(1, ...names.map((name) => name.split(WHITESPACE).length));
}

const WORD = /\S+/g;

/**
 * Splits a one-line entry into title words and tokens. `read` turns the text
 * of a token into what it sets, or null for title text. A "#" or "@" word
 * may run on over the next words (up to `span` in all) for a name with
 * spaces; the longest run that reads as a token wins. The task quick add and
 * the event editor's title share this.
 */
export function scanEntry<T>(
	text: string,
	span: number,
	read: (token: string) => T | null
): {
	title: string;
	tokens: Array<{ end: number; start: number; value: T }>;
} {
	const words = [...text.matchAll(WORD)].map((match) => ({
		end: match.index + match[0].length,
		start: match.index,
		text: match[0],
	}));
	const title: string[] = [];
	const tokens: Array<{ end: number; start: number; value: T }> = [];
	let index = 0;
	while (index < words.length) {
		const first = words[index] as (typeof words)[number];
		const named = first.text.startsWith("#") || first.text.startsWith("@");
		let found: { end: number; start: number; value: T } | null = null;
		for (
			let count = named ? Math.min(span, words.length - index) : 1;
			count > 0 && !found;
			count -= 1
		) {
			const run = words.slice(index, index + count);
			const value = read(run.map((word) => word.text).join(" "));
			if (value !== null) {
				found = {
					end: run.at(-1)?.end ?? first.end,
					start: first.start,
					value,
				};
			}
		}
		if (found) {
			tokens.push(found);
			index += words
				.slice(index)
				.filter((word) => word.start < (found?.end ?? 0)).length;
		} else {
			title.push(first.text);
			index += 1;
		}
	}
	return { title: title.join(" "), tokens };
}

/**
 * Reads Todoist-style tokens out of a one-line entry:
 * "p1", "#プロジェクト", "@ラベル" (or the label's own "@name"), "今日/明日/明後日".
 * A name with spaces is read whole ("#Side project"), longest first.
 * Unknown #/@ tokens stay in the title so nothing typed is lost. Returns the
 * fields and where each token stands in the text, for the box to mark them.
 */
export function readQuickAdd(
	text: string,
	context: QuickAddContext
): { result: QuickAddResult; tokens: QuickAddToken[] } {
	const result: QuickAddResult = { labelIds: [], title: "" };
	// applyToken changes the result only for a token it reads.
	const scanned = scanEntry(text, longestName(context), (token) => {
		const kind = applyToken(token, result, context);
		return kind
			? {
					kind,
					priority: kind === "priority" ? result.priority : undefined,
					projectId: kind === "project" ? result.projectId : undefined,
				}
			: null;
	});
	const tokens: QuickAddToken[] = scanned.tokens.map((token) => ({
		end: token.end,
		start: token.start,
		...token.value,
	}));
	result.title = scanned.title;
	return { result, tokens };
}

/** The fields a one-line entry sets; see `readQuickAdd`. */
export function parseQuickAdd(
	text: string,
	context: QuickAddContext
): QuickAddResult {
	return readQuickAdd(text, context).result;
}

/** Projects in tree order with their depth, children after their parent. */
export function flattenProjects(
	projects: Project[]
): Array<Project & { depth: number }> {
	const byParent = new Map<string | null, Project[]>();
	const ids = new Set(projects.map((p) => p.id));
	for (const item of projects) {
		const parent =
			item.parentId && ids.has(item.parentId) ? item.parentId : null;
		byParent.set(parent, [...(byParent.get(parent) ?? []), item]);
	}
	const result: Array<Project & { depth: number }> = [];
	const visit = (parent: string | null, depth: number) => {
		for (const item of byParent.get(parent) ?? []) {
			result.push({ ...item, depth });
			visit(item.id, depth + 1);
		}
	};
	visit(null, 0);
	return result;
}

/** "大学 / 研究", or "" for no project or one that is gone. */
export function projectPath(projects: Project[], id: string | null): string {
	return pathOf(projects, id) ?? "";
}

/**
 * The project a typed name stands for ("#研究" in quick add and in the
 * timer). Several can share a name under different parents: the one already
 * picked wins, then an open one.
 */
export function findProjectByName(
	projects: Project[],
	name: string,
	preferredId?: string | null
): Project | null {
	const wanted = lower(name);
	const named = projects.filter((item) => lower(item.name) === wanted);
	return (
		named.find((item) => item.id === preferredId) ??
		named.find((item) => !item.archived) ??
		named[0] ??
		null
	);
}

export const TASK_VIEW_OPTIONS = [
	{ label: "今日", value: "today" },
	{ label: "近日", value: "upcoming" },
	{ label: "インボックス", value: "inbox" },
	{ label: "すべて", value: "open" },
] as const;
export type TaskView = (typeof TASK_VIEW_OPTIONS)[number]["value"];

export interface TaskGroup {
	key: string;
	tasks: Task[];
	/** Empty when the list needs no heading. */
	title: string;
}

function isOverdue(task: Task, today: string): boolean {
	return (
		(task.scheduledDate !== null && task.scheduledDate < today) ||
		(task.deadline !== null && task.deadline < today)
	);
}

/** The first future date the task is due, for the upcoming view. */
function upcomingDay(task: Task, today: string): string | null {
	const days = [task.scheduledDate, task.deadline].filter(
		(day): day is string => day !== null && day > today
	);
	return days.sort()[0] ?? null;
}

function groupBy(
	tasks: Task[],
	keyOf: (task: Task) => string
): Map<string, Task[]> {
	const groups = new Map<string, Task[]>();
	for (const task of tasks) {
		const key = keyOf(task);
		groups.set(key, [...(groups.get(key) ?? []), task]);
	}
	return groups;
}

/**
 * Splits a view's tasks into headed groups. Tasks keep the server's order
 * inside each group.
 */
export function groupTasks(
	tasks: Task[],
	view: TaskView,
	context: { projects: Project[]; today: string }
): TaskGroup[] {
	const { projects, today } = context;
	if (view === "today") {
		const overdue = tasks.filter((task) => isOverdue(task, today));
		const rest = tasks.filter((task) => !isOverdue(task, today));
		return [
			{ key: "overdue", tasks: overdue, title: "期限切れ" },
			{ key: "today", tasks: rest, title: overdue.length ? "今日" : "" },
		].filter((group) => group.tasks.length > 0);
	}
	if (view === "upcoming") {
		const groups = groupBy(tasks, (task) => upcomingDay(task, today) ?? "");
		return [...groups.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([day, items]) => ({
				key: day,
				tasks: items,
				title: day ? formatDay(day, today) : "日付なし",
			}));
	}
	if (view === "open") {
		const groups = groupBy(tasks, (task) => task.projectId ?? "");
		const order = ["", ...flattenProjects(projects).map((p) => p.id)];
		const known = new Set(order);
		const unknown = [...groups.keys()].filter((key) => !known.has(key));
		return [...order, ...unknown]
			.filter((key) => groups.has(key))
			.map((key) => ({
				key: key || "inbox",
				tasks: groups.get(key) ?? [],
				title: key ? projectPath(projects, key) || "不明" : "インボックス",
			}));
	}
	return tasks.length ? [{ key: view, tasks, title: "" }] : [];
}

export interface CompletionGroup {
	items: Completion[];
	key: string;
	title: string;
}

/**
 * Completions by the local day they were made, keeping the server's newest
 * first order: "今日", "昨日", then dates.
 */
export function groupCompletions(
	items: Completion[],
	today: string
): CompletionGroup[] {
	const groups = new Map<string, Completion[]>();
	for (const item of items) {
		const day = dayKey(new Date(item.completedAt));
		groups.set(day, [...(groups.get(day) ?? []), item]);
	}
	return [...groups.entries()].map(([day, list]) => ({
		items: list,
		key: day,
		title: formatDay(day, today),
	}));
}
