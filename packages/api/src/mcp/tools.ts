import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { formatDuration, formatLocalTime } from "../format";
import {
	EVENT_COLOR_ORDER,
	EVENT_COLORS,
	type EventColorId,
	isEventColorId,
	PROJECT_EVENT_COLOR,
} from "../google/colors";
import {
	calendarId,
	EVENT_REPEATS,
	eventDescription,
	eventId,
	eventLocation,
	eventTitle,
} from "../google/schema";
import { MAX_HEALTH_DAYS, type SleepNight } from "../health/summary";
import { thin } from "../location/schema";
import { resolveProject } from "../projects/resolve";
import { descendants, projectPath, treeOrder } from "../projects/tree";
import type { Caller } from "../routers/index";
import type { LocationPoint } from "../routers/location";
import { addDays, diffDays } from "../tasks/dates";
import {
	dayKey,
	MAX_TASK_LABELS,
	taskPriority,
	taskFields as taskShape,
	taskTitle,
} from "../tasks/schema";
import { TASK_VIEWS } from "../tasks/views";
import { threadFields } from "../threads/schema";
import { DAY, entryDescription, MAX_LIST_SPAN } from "../time/schema";
import { localDay } from "../time/summary";
import { startTimer, stopTimer, timerStatus } from "../time/timer";
import { startOfDayIn } from "../time/zone";

/**
 * The tools Claude can call over MCP. Each one runs through the tRPC
 * procedures, so validation and ownership rules stay in one place.
 */

type Project = Awaited<ReturnType<Caller["project"]["list"]>>[number];
type Label = Awaited<ReturnType<Caller["label"]["list"]>>[number];
type Task = Awaited<ReturnType<Caller["task"]["list"]>>[number];

export interface ToolEnv {
	caller: Caller;
	now: number;
	timeZone: string;
}

export interface ToolAnnotations {
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
	readOnlyHint?: boolean;
}

export interface Tool<Input extends z.ZodType = z.ZodType> {
	annotations: ToolAnnotations;
	description: string;
	input: Input;
	name: string;
	run: (input: z.infer<Input>, env: ToolEnv) => Promise<unknown>;
	title: string;
}

/** Keeps each tool's input type while storing them in one list. */
function defineTool<Input extends z.ZodType>(tool: Tool<Input>): Tool {
	return tool as unknown as Tool;
}

const LABEL_MARK = /^@/;
const MAX_TASKS = 100;
const MAX_ENTRIES = 100;
const MAX_EVENT_DAYS = 31;

const day = dayKey;
const priority = taskPriority.describe(
	"1 is the most urgent (p1), 4 is the default"
);
const projectRef = z
	.string()
	.trim()
	.min(1)
	.describe('Project name or path such as "大学 / 研究"');

function fail(message: string): never {
	throw new TRPCError({ code: "BAD_REQUEST", message });
}

/** Drops empty fields so results stay short for the model. */
function compact<T extends Record<string, unknown>>(value: T): Partial<T> {
	return Object.fromEntries(
		Object.entries(value).filter(
			([, item]) =>
				item !== null &&
				item !== undefined &&
				item !== "" &&
				!(Array.isArray(item) && item.length === 0)
		)
	) as Partial<T>;
}

function resolveLabels(labels: Label[], names: string[]): string[] {
	return names.map((name) => {
		const wanted = name.trim().replace(LABEL_MARK, "").toLowerCase();
		const match = labels.find((item) => item.name.toLowerCase() === wanted);
		if (!match) {
			const known = labels.map((item) => item.name).join(", ");
			fail(`Unknown label "${name}". Labels: ${known || "(none)"}`);
		}
		return match.id;
	});
}

function describeTask(task: Task, projects: Project[]) {
	return compact({
		deadline: task.deadline,
		estimateMinutes: task.estimateMinutes,
		id: task.id,
		labels: task.labels.map((item) => item.name),
		note: task.note,
		priority: task.priority,
		project: projectPath(projects, task.projectId),
		recurrence: task.recurrence,
		scheduledDate: task.scheduledDate,
		scheduledTime: task.scheduledTime,
		startDate: task.startDate,
		title: task.title,
	});
}

/** The task router's fields, with labels by name and hints for the model. */
const taskFields = {
	deadline: taskShape.deadline.describe("締め切り: the due date"),
	estimateMinutes: taskShape.estimateMinutes,
	labels: z
		.array(z.string())
		.max(MAX_TASK_LABELS)
		.optional()
		.describe("Label names; replaces the task's labels"),
	note: taskShape.note,
	priority: priority.optional(),
	recurrence: taskShape.recurrence.describe(
		'Repeat rule. basis "schedule" repeats on fixed dates, "completion" counts from the day it is done'
	),
	scheduledDate: taskShape.scheduledDate.describe(
		"予定日: the day planned to do it"
	),
	scheduledTime: taskShape.scheduledTime.describe(
		"HH:MM on the scheduled day; places the task on the calendar for its estimate (30 minutes without one)"
	),
	startDate: taskShape.startDate.describe(
		"最速実行可能日: hidden from Today until this day"
	),
};

async function taskInput(
	env: ToolEnv,
	input: {
		labels?: string[];
		project?: string | null;
	}
) {
	const [projects, labels] = await Promise.all([
		env.caller.project.list(),
		input.labels ? env.caller.label.list() : Promise.resolve([]),
	]);
	return {
		labelIds: input.labels ? resolveLabels(labels, input.labels) : undefined,
		projectId:
			input.project === undefined
				? undefined
				: input.project && resolveProject(projects, input.project).id,
		projects,
	};
}

const listTasks = defineTool({
	name: "list_tasks",
	title: "タスクを見る",
	description:
		'Lists open tasks. view "today": due, scheduled or next-labelled tasks that can start today; "upcoming": the next 14 days; "inbox": tasks without a project; "open": everything. Optional project (includes subprojects) and a text query.',
	annotations: { readOnlyHint: true },
	input: z.object({
		project: projectRef.optional(),
		query: z.string().trim().min(1).optional(),
		view: z.enum(TASK_VIEWS).default("today"),
	}),
	run: async (input, env) => {
		const today = localDay(env.now, env.timeZone);
		const [tasks, projects] = await Promise.all([
			env.caller.task.list({ today, view: input.view }),
			env.caller.project.list(),
		]);
		const scope = input.project
			? descendants(projects, resolveProject(projects, input.project).id)
			: null;
		const query = input.query?.toLowerCase();
		const matches = tasks.filter(
			(task) =>
				(!scope || (task.projectId !== null && scope.has(task.projectId))) &&
				(!query ||
					task.title.toLowerCase().includes(query) ||
					task.note.toLowerCase().includes(query))
		);
		return {
			count: matches.length,
			tasks: matches
				.slice(0, MAX_TASKS)
				.map((task) => describeTask(task, projects)),
			today,
		};
	},
});

const listCompletedTasks = defineTool({
	name: "list_completed_tasks",
	title: "完了したタスクを見る",
	description:
		"Lists tasks completed in a date range (inclusive), newest first, at most 100. Defaults to the last 7 days. Each round of a recurring task is listed with the dates it had. Optional project (includes subprojects) and a text query.",
	annotations: { readOnlyHint: true },
	input: z.object({
		from: day.optional(),
		project: projectRef.optional(),
		query: z.string().trim().min(1).optional(),
		to: day.optional(),
	}),
	run: async (input, env) => {
		const today = localDay(env.now, env.timeZone);
		const from = input.from ?? addDays(input.to ?? today, -6);
		const range = dayRange(from, input.to ?? today, env.timeZone);
		const [completions, projects] = await Promise.all([
			env.caller.task.completions({
				limit: 200,
				since: range.from,
				until: range.to,
			}),
			env.caller.project.list(),
		]);
		const scope = input.project
			? descendants(projects, resolveProject(projects, input.project).id)
			: null;
		const query = input.query?.toLowerCase();
		const matches = completions.items.filter(
			({ task }) =>
				(!scope || (task.projectId !== null && scope.has(task.projectId))) &&
				(!query ||
					task.title.toLowerCase().includes(query) ||
					task.note.toLowerCase().includes(query))
		);
		return {
			count: matches.length,
			from,
			tasks: matches.slice(0, MAX_TASKS).map((item) =>
				compact({
					completedAt: formatLocalTime(
						item.completedAt.getTime(),
						env.timeZone
					),
					deadline: item.deadline,
					id: item.task.id,
					project: projectPath(projects, item.task.projectId),
					recurring: item.task.recurrence ? true : undefined,
					scheduledDate: item.scheduledDate,
					title: item.task.title,
				})
			),
			to: input.to ?? today,
		};
	},
});

const addTask = defineTool({
	name: "add_task",
	title: "タスクを追加",
	description:
		"Adds a task. Without a project it goes to the inbox. Turn relative dates (明日, 来週の月曜) into YYYY-MM-DD yourself.",
	annotations: {},
	input: z.object({
		...taskFields,
		project: projectRef.optional(),
		title: taskTitle,
	}),
	run: async (input, env) => {
		const { labels, project, ...fields } = input;
		const refs = await taskInput(env, { labels, project });
		const task = await env.caller.task.create({
			...fields,
			labelIds: refs.labelIds,
			projectId: refs.projectId,
		});
		return { added: describeTask(task, refs.projects) };
	},
});

const updateTask = defineTool({
	name: "update_task",
	title: "タスクを変更",
	description:
		"Changes a task found with list_tasks. Only the given fields change; pass null to clear a date, or project null to move it to the inbox.",
	annotations: { idempotentHint: true },
	input: z.object({
		...taskFields,
		id: z.string().min(1),
		project: projectRef.nullish(),
		title: taskTitle.optional(),
	}),
	run: async (input, env) => {
		const { labels, project, ...fields } = input;
		const refs = await taskInput(env, { labels, project });
		const task = await env.caller.task.update({
			...fields,
			labelIds: refs.labelIds,
			projectId: project === null ? null : refs.projectId,
		});
		return { updated: describeTask(task, refs.projects) };
	},
});

const completeTask = defineTool({
	name: "complete_task",
	title: "タスクを完了",
	description:
		"Completes a task. A recurring task moves to its next occurrence instead.",
	annotations: {},
	input: z.object({ id: z.string().min(1) }),
	run: async (input, env) => {
		const result = await env.caller.task.complete({
			id: input.id,
			today: localDay(env.now, env.timeZone),
		});
		const projects = await env.caller.project.list();
		return {
			next: result.recurring ? describeTask(result.task, projects) : undefined,
			text: result.recurring
				? "完了して次の回に進めました"
				: `完了しました: ${result.task.title}`,
		};
	},
});

const deleteTask = defineTool({
	name: "delete_task",
	title: "タスクを削除",
	description:
		"Deletes a task for good. Prefer complete_task for finished work; confirm with the user first.",
	annotations: { destructiveHint: true, idempotentHint: true },
	input: z.object({ id: z.string().min(1) }),
	run: async (input, env) => {
		await env.caller.task.delete({ id: input.id });
		return { deleted: input.id };
	},
});

const listProjects = defineTool({
	name: "list_projects",
	title: "プロジェクトとラベル",
	description:
		"Lists projects (shared by tasks and time tracking) and task labels.",
	annotations: { readOnlyHint: true },
	input: z.object({}),
	run: async (_input, env) => {
		const [projects, labels] = await Promise.all([
			env.caller.project.list(),
			env.caller.label.list(),
		]);
		return {
			labels: labels.map((item) => item.name),
			projects: treeOrder(projects.filter((item) => !item.archived)).map(
				(item) => ({ id: item.id, path: projectPath(projects, item.id) })
			),
		};
	},
});

const getTimer = defineTool({
	name: "get_timer",
	title: "計測中の記録",
	description:
		"Shows what the timer is tracking now, if anything. Its id works with update_time_entry, e.g. to move the start of the running entry.",
	annotations: { readOnlyHint: true },
	input: z.object({}),
	run: async (_input, env) => {
		const [status, entry] = await Promise.all([
			timerStatus(env.caller, env.now),
			env.caller.time.current(),
		]);
		return entry ? { id: entry.id, ...status } : status;
	},
});

const offsetDateTime = z.iso
	.datetime({ offset: true })
	.describe("ISO 8601 with offset, e.g. 2026-11-06T10:00:00+09:00");

const startTimerTool = defineTool({
	name: "start_timer",
	title: "計測を始める",
	description:
		"Starts the timer, stopping any running entry. With taskId the description and project come from the task. start backdates it, e.g. 「30 分前から計測して」; a running entry then ends there.",
	annotations: {},
	input: z.object({
		description: entryDescription.optional(),
		project: projectRef.optional(),
		start: offsetDateTime
			.optional()
			.describe("When it began, within the past week; now when omitted"),
		taskId: z.string().min(1).optional(),
	}),
	run: ({ start, ...input }, env) =>
		startTimer(
			env.caller,
			{ ...input, startedAt: start ? Date.parse(start) : undefined },
			env.now
		),
});

const stopTimerTool = defineTool({
	name: "stop_timer",
	title: "計測を止める",
	description:
		"Stops the running timer. end stops it at a time already past, for a timer left running, e.g. 「18 時に止めたことにして」.",
	annotations: { idempotentHint: true },
	input: z.object({
		end: offsetDateTime
			.optional()
			.describe("When it ended, after its start; now when omitted"),
	}),
	run: (input, env) =>
		stopTimer(env.caller, input.end ? Date.parse(input.end) : undefined),
});

type Entry = Awaited<ReturnType<Caller["time"]["create"]>>;

/** An entry as Claude reads it: local times, project path and its id. */
function describeEntry(entry: Entry, projects: Project[], env: ToolEnv) {
	return compact({
		billable: entry.billable,
		description: entry.description,
		duration: formatDuration((entry.endedAt ?? env.now) - entry.startedAt),
		end: entry.endedAt
			? formatLocalTime(entry.endedAt, env.timeZone)
			: "計測中",
		id: entry.id,
		project: projectPath(projects, entry.projectId),
		start: formatLocalTime(entry.startedAt, env.timeZone),
		taskId: entry.taskId,
	});
}

const addTimeEntry = defineTool({
	name: "add_time_entry",
	title: "記録を追加",
	description:
		"Records time already spent, e.g. 「昨日 10 時から 2 時間、論文を読んだ」. With taskId the description and project come from the task unless given.",
	annotations: {},
	input: z.object({
		billable: z.boolean().optional(),
		description: entryDescription.optional(),
		end: offsetDateTime,
		project: projectRef.optional(),
		start: offsetDateTime,
		taskId: z.string().min(1).optional(),
	}),
	run: async (input, env) => {
		const projects = await env.caller.project.list();
		const entry = await env.caller.time.create({
			billable: input.billable,
			description: input.description,
			endedAt: Date.parse(input.end),
			projectId: input.project
				? resolveProject(projects, input.project).id
				: undefined,
			startedAt: Date.parse(input.start),
			taskId: input.taskId,
		});
		return { added: describeEntry(entry, projects, env) };
	},
});

const updateTimeEntry = defineTool({
	name: "update_time_entry",
	title: "記録を変更",
	description:
		"Changes a time entry found with time_report or get_timer. Only the given fields change; project null removes its project, taskId null unlinks its task. end on the running entry stops it there.",
	annotations: { idempotentHint: true },
	input: z.object({
		billable: z.boolean().optional(),
		description: entryDescription.optional(),
		end: offsetDateTime.optional(),
		id: z.string().min(1),
		project: projectRef.nullish(),
		start: offsetDateTime.optional(),
		taskId: z.string().min(1).nullish(),
	}),
	run: async (input, env) => {
		const projects = await env.caller.project.list();
		const entry = await env.caller.time.update({
			billable: input.billable,
			description: input.description,
			endedAt: input.end ? Date.parse(input.end) : undefined,
			id: input.id,
			projectId: input.project
				? resolveProject(projects, input.project).id
				: input.project,
			startedAt: input.start ? Date.parse(input.start) : undefined,
			taskId: input.taskId,
		});
		return { updated: describeEntry(entry, projects, env) };
	},
});

const deleteTimeEntry = defineTool({
	name: "delete_time_entry",
	title: "記録を削除",
	description:
		"Deletes a time entry found with time_report or get_timer, e.g. a duplicate or a timer left running by mistake. Cannot be undone.",
	annotations: { destructiveHint: true, idempotentHint: true },
	input: z.object({ id: z.string().min(1) }),
	run: async (input, env) => {
		await env.caller.time.delete({ id: input.id });
		return { deleted: input.id, text: "記録を削除しました" };
	},
});

function dayRange(from: string, to: string | undefined, timeZone: string) {
	const last = to ?? from;
	if (last < from) {
		fail("to must not be before from");
	}
	return {
		from: startOfDayIn(from, timeZone),
		to: startOfDayIn(addDays(last, 1), timeZone),
	};
}

const timeReport = defineTool({
	name: "time_report",
	title: "記録の集計",
	description:
		"Totals tracked time per project and per day for a date range (inclusive), with billable amounts in yen. Lists entries (newest first, at most 100) with their ids when the range is 62 days or less; change or delete one with update_time_entry or delete_time_entry.",
	annotations: { readOnlyHint: true },
	input: z.object({ from: day, to: day.optional() }),
	run: async (input, env) => {
		const range = dayRange(input.from, input.to, env.timeZone);
		const [summary, projects] = await Promise.all([
			env.caller.time.summary({ ...range, timeZone: env.timeZone }),
			env.caller.project.list(),
		]);
		const entries =
			range.to - range.from <= MAX_LIST_SPAN
				? await env.caller.time.list(range)
				: [];
		return {
			amountYen: summary.amount,
			days: summary.days.map((item) => ({
				day: item.day,
				total: formatDuration(item.durationMs),
			})),
			entries: entries
				.slice(0, MAX_ENTRIES)
				.map((entry) => describeEntry(entry, projects, env)),
			projects: summary.projects.map((item) =>
				compact({
					amountYen: item.amount,
					project: projectPath(projects, item.projectId) ?? "プロジェクトなし",
					total: formatDuration(item.durationMs),
				})
			),
			total: formatDuration(summary.durationMs),
		};
	},
});

const listEvents = defineTool({
	name: "list_events",
	title: "予定を見る",
	description:
		"Lists Google Calendar events from the calendars shown in Mine, for a date range (inclusive, up to 31 days). Each event has the id and calendarId that update_event and delete_event take.",
	annotations: { openWorldHint: true, readOnlyHint: true },
	input: z.object({ from: day, to: day.optional() }),
	run: async (input, env) => {
		const range = dayRange(input.from, input.to, env.timeZone);
		if (range.to - range.from > MAX_EVENT_DAYS * DAY) {
			fail(`The range must be ${MAX_EVENT_DAYS} days or less`);
		}
		const result = await env.caller.calendar.events({
			timeMax: new Date(range.to).toISOString(),
			timeMin: new Date(range.from).toISOString(),
		});
		const projects = result.events.some((event) => event.projectId)
			? await env.caller.project.list()
			: [];
		const names = new Map(result.calendars.map((item) => [item.id, item.name]));
		return {
			events: result.events
				.sort((a, b) => a.start.localeCompare(b.start))
				.map((event) =>
					compact({
						allDay: event.allDay || undefined,
						calendar: names.get(event.calendarId),
						calendarId: event.calendarId,
						color: event.colorId ? EVENT_COLORS[event.colorId].name : undefined,
						description: event.description,
						// Google ends an all-day event on the day after its last.
						end: event.allDay
							? addDays(event.end, -1)
							: formatLocalTime(Date.parse(event.end), env.timeZone),
						location: event.location,
						id: event.id,
						project: projectPath(projects, event.projectId),
						recurring: event.recurring || undefined,
						start: event.allDay
							? event.start
							: formatLocalTime(Date.parse(event.start), env.timeZone),
						title: event.title,
					})
				),
		};
	},
});

const eventEdge = z
	.union([offsetDateTime, day])
	.describe(
		"ISO 8601 with offset for a timed event, or YYYY-MM-DD for an all-day one"
	);

/**
 * The event's times as the calendar router takes them. Both ends are days
 * (an all-day event, the end being its last day) or both are instants.
 */
function eventTimes(start: string, end: string, timeZone: string) {
	const startIsDay = day.safeParse(start).success;
	if (startIsDay !== day.safeParse(end).success) {
		fail("start and end must both be dates or both be date-times");
	}
	return startIsDay
		? { allDay: true as const, end: addDays(end, 1), start }
		: { allDay: false as const, end, start, timeZone };
}

const eventColor = z
	.string()
	.trim()
	.min(1)
	.describe(
		`Google Calendar color: ${EVENT_COLOR_ORDER.map((id) => EVENT_COLORS[id].name).join(", ")}, or its id 1-11`
	);

function resolveColor(value: string): EventColorId {
	if (isEventColorId(value)) {
		return value;
	}
	const found = EVENT_COLOR_ORDER.find((id) => EVENT_COLORS[id].name === value);
	if (!found) {
		const names = EVENT_COLOR_ORDER.map((id) => EVENT_COLORS[id].name);
		fail(`Unknown color "${value}". Colors: ${names.join(", ")}`);
	}
	return found;
}

/**
 * The project and color an event is written with. A project given without
 * a color also gives the event the project's color, as the web app does.
 */
async function eventStyle(
	env: ToolEnv,
	input: { color?: string | null; project?: string | null }
) {
	const projects = input.project ? await env.caller.project.list() : [];
	const project = input.project
		? resolveProject(projects, input.project)
		: undefined;
	let colorId: EventColorId | null | undefined;
	if (input.color === null) {
		colorId = null;
	} else if (input.color) {
		colorId = resolveColor(input.color);
	} else if (project) {
		colorId = PROJECT_EVENT_COLOR[project.color];
	}
	return {
		colorId,
		projectId: input.project === null ? null : project?.id,
		projects,
	};
}

function describeEvent(
	event: Awaited<ReturnType<Caller["calendar"]["createEvent"]>>,
	timeZone: string,
	projects: Project[] = []
) {
	return compact({
		allDay: event.allDay || undefined,
		calendarId: event.calendarId,
		color: event.colorId ? EVENT_COLORS[event.colorId].name : undefined,
		end: event.allDay
			? addDays(event.end, -1)
			: formatLocalTime(Date.parse(event.end), timeZone),
		id: event.id,
		location: event.location,
		project: projectPath(projects, event.projectId),
		start: event.allDay
			? event.start
			: formatLocalTime(Date.parse(event.start), timeZone),
		title: event.title,
	});
}

const addEvent = defineTool({
	name: "add_event",
	title: "予定を追加",
	description:
		"Adds an event to Google Calendar: the primary calendar unless calendar names another one the user can edit. For an all-day event give dates, end being the last day (the same day for one day). A project ties the event to a Mine project and, without a color, gives it the project's color.",
	annotations: { openWorldHint: true },
	input: z.object({
		calendar: z
			.string()
			.trim()
			.min(1)
			.optional()
			.describe("Calendar name or id; the primary calendar by default"),
		color: eventColor.optional(),
		description: eventDescription.optional(),
		end: eventEdge,
		location: eventLocation.optional(),
		project: projectRef.optional(),
		repeat: z
			.enum(EVENT_REPEATS)
			.optional()
			.describe("Makes it a repeating event, on the start's weekday or day"),
		start: eventEdge,
		title: eventTitle,
	}),
	run: async (input, env) => {
		const calendars = await env.caller.calendar.calendars();
		const wanted = input.calendar?.toLowerCase();
		const calendar = wanted
			? calendars.find(
					(item) =>
						item.id.toLowerCase() === wanted ||
						item.name.toLowerCase() === wanted
				)
			: calendars.find((item) => item.primary);
		if (!calendar) {
			const known = calendars.map((item) => item.name).join(", ");
			fail(`Unknown calendar "${input.calendar}". Calendars: ${known}`);
		}
		if (!calendar.writable) {
			fail(`The calendar "${calendar.name}" cannot be edited`);
		}
		const style = await eventStyle(env, input);
		const event = await env.caller.calendar.createEvent({
			calendarId: calendar.id,
			colorId: style.colorId,
			description: input.description,
			location: input.location,
			projectId: style.projectId,
			repeat: input.repeat,
			title: input.title,
			when: eventTimes(input.start, input.end, env.timeZone),
		});
		return describeEvent(event, env.timeZone, style.projects);
	},
});

const updateEvent = defineTool({
	name: "update_event",
	title: "予定を変更",
	description:
		"Changes a Google Calendar event found with list_events. Fields left out stay; give start and end together. On a repeating event only that occurrence changes. color null goes back to the calendar's color; project null unties the project. A new project without a color also gives the event the project's color.",
	annotations: { idempotentHint: true, openWorldHint: true },
	input: z.object({
		calendarId,
		color: eventColor.nullish(),
		description: eventDescription.optional(),
		end: eventEdge.optional(),
		id: eventId,
		location: eventLocation.optional(),
		project: projectRef.nullish(),
		start: eventEdge.optional(),
		title: eventTitle.optional(),
	}),
	run: async (input, env) => {
		if ((input.start === undefined) !== (input.end === undefined)) {
			fail("Give start and end together");
		}
		const style = await eventStyle(env, input);
		const event = await env.caller.calendar.updateEvent({
			calendarId: input.calendarId,
			colorId: style.colorId,
			description: input.description,
			eventId: input.id,
			location: input.location,
			projectId: style.projectId,
			title: input.title,
			when:
				input.start && input.end
					? eventTimes(input.start, input.end, env.timeZone)
					: undefined,
		});
		return describeEvent(event, env.timeZone, style.projects);
	},
});

const deleteEvent = defineTool({
	name: "delete_event",
	title: "予定を削除",
	description:
		"Deletes a Google Calendar event found with list_events. On a repeating event only that occurrence is deleted.",
	annotations: { destructiveHint: true, openWorldHint: true },
	input: z.object({ calendarId, id: eventId }),
	run: async (input, env) => {
		await env.caller.calendar.deleteEvent({
			calendarId: input.calendarId,
			eventId: input.id,
		});
		return { deleted: input.id };
	},
});

const THREAD_STATUS_TEXT = {
	done: "完了",
	waiting: "あなた待ち",
	working: "作業中",
} as const;

const reportThread = defineTool({
	name: "report_thread_status",
	title: "スレッドの状況を記録",
	description:
		"Records what this Claude conversation or session is doing, so the user can see all their threads in Mine. Report when substantial work starts (working), when you need the user (waiting, with nextAction saying exactly what they must do), and when finished (done). Pass the id from your previous report to update the same thread, and the conversation URL if you know it. Write title, summary and nextAction in short Japanese.",
	annotations: { idempotentHint: true },
	input: z.object({
		...threadFields,
		id: threadFields.id.describe("The id returned by your previous report"),
		project: projectRef.optional(),
		summary: threadFields.summary.describe(
			"One or two sentences on the current state"
		),
	}),
	run: async (input, env) => {
		const { project, ...fields } = input;
		const projectId = project
			? resolveProject(await env.caller.project.list(), project).id
			: undefined;
		const thread = await env.caller.thread.report({ ...fields, projectId });
		return {
			id: thread.id,
			text: `記録しました: ${thread.title}（${THREAD_STATUS_TEXT[thread.status]}）`,
		};
	},
});

const listThreads = defineTool({
	name: "list_threads",
	title: "スレッドを見る",
	description:
		"Lists the Claude threads that reported to Mine, newest first: what each is doing and which are waiting for the user.",
	annotations: { readOnlyHint: true },
	input: z.object({ includeDone: z.boolean().default(false) }),
	run: async (input, env) => {
		const [threads, projects] = await Promise.all([
			env.caller.thread.list({ includeDone: input.includeDone }),
			env.caller.project.list(),
		]);
		return {
			threads: threads.map((thread) =>
				compact({
					id: thread.id,
					nextAction: thread.nextAction,
					project: projectPath(projects, thread.projectId),
					status: thread.status,
					summary: thread.summary,
					title: thread.title,
					updated: formatLocalTime(thread.updatedAt, env.timeZone),
					url: thread.url,
				})
			),
		};
	},
});

const MAX_LOCATION_DAYS = 7;
const MAX_TOOL_POINTS = 200;
const MAX_HOME_EVENT_DAYS = 31;
const coordinate = (value: number) => Math.round(value * 1e6) / 1e6;

function describePoint(point: LocationPoint, env: ToolEnv) {
	return compact({
		accuracyM: point.accuracy === null ? null : Math.round(point.accuracy),
		battery: point.battery,
		lat: coordinate(point.latitude),
		lng: coordinate(point.longitude),
		speedKmh:
			point.speedKmh === null ? null : Math.round(point.speedKmh * 10) / 10,
		time: formatLocalTime(point.recordedAt, env.timeZone),
	});
}

const getLocation = defineTool({
	name: "get_location",
	title: "今の位置",
	description:
		"Where the user's phone was at its latest report (sent by MacroDroid every few minutes): coordinates, accuracy in metres, how many minutes ago, battery, and a Google Maps link. Old points mean the phone stopped reporting, not that the user stayed there.",
	annotations: { readOnlyHint: true },
	input: z.object({}),
	run: async (_input, env) => {
		const point = await env.caller.location.latest();
		if (!point) {
			return { text: "位置はまだ届いていません" };
		}
		return {
			...describePoint(point, env),
			mapUrl: `https://www.google.com/maps/search/?api=1&query=${coordinate(point.latitude)},${coordinate(point.longitude)}`,
			minutesAgo: Math.max(
				0,
				Math.round((env.now - point.recordedAt) / 60_000)
			),
		};
	},
});

const listLocations = defineTool({
	name: "list_locations",
	title: "位置の履歴",
	description:
		"The phone's location history for a date range (inclusive, up to 7 days), oldest first. Long ranges are thinned evenly to 200 points; count says how many were recorded. Only the last 90 days are kept.",
	annotations: { readOnlyHint: true },
	input: z.object({ from: day, to: day.optional() }),
	run: async (input, env) => {
		const range = dayRange(input.from, input.to, env.timeZone);
		if (range.to - range.from > MAX_LOCATION_DAYS * DAY) {
			fail(`The range must be ${MAX_LOCATION_DAYS} days or less`);
		}
		const points = await env.caller.location.list(range);
		return {
			count: points.length,
			points: thin(points, MAX_TOOL_POINTS).map((point) =>
				describePoint(point, env)
			),
		};
	},
});

const listHomeDevices = defineTool({
	name: "list_home_devices",
	title: "家の機器を見る",
	description:
		"Lists the user's SwitchBot devices and the infrared remotes their hubs learned (TV, air conditioner, lights…), with the id that get_home_device and control_home_device take. remote is true for an infrared remote, whose state cannot be read.",
	annotations: { openWorldHint: true, readOnlyHint: true },
	input: z.object({}),
	run: async (_input, env) => ({
		devices: (await env.caller.home.devices()).map((device) =>
			compact({
				id: device.id,
				name: device.name,
				remote: device.remote || null,
				type: device.type,
			})
		),
	}),
});

const getHomeDevice = defineTool({
	name: "get_home_device",
	title: "家の機器の状態",
	description:
		"The current state of one SwitchBot device as it reports it: power, temperature and humidity, battery, position, lock state and so on. Infrared remotes have no state.",
	annotations: { openWorldHint: true, readOnlyHint: true },
	input: z.object({ id: z.string().trim().min(1).describe("Device id") }),
	run: async (input, env) => ({
		status: await env.caller.home.status({ deviceId: input.id }),
	}),
});

const controlHomeDevice = defineTool({
	name: "control_home_device",
	title: "家の機器を操作",
	description:
		'Sends a command to a SwitchBot device or infrared remote and logs it. Common commands: turnOn, turnOff, press (Bot), setPosition with "0,ff,50" (Curtain to 50%), lock and unlock (Lock), setAll with "26,2,1,on" (air conditioner: temperature, mode 1 auto 2 cool 3 dry 4 fan 5 heat, fan 1 auto 2 low 3 medium 4 high, power). A button the user taught a remote takes its name with commandType "customize". Confirm with the user before unlocking a door or anything they would not expect.',
	annotations: { openWorldHint: true },
	input: z.object({
		command: z.string().trim().min(1).describe("SwitchBot command name"),
		commandType: z.enum(["command", "customize"]).optional(),
		id: z.string().trim().min(1).describe("Device id"),
		parameter: z
			.union([z.string(), z.number()])
			.optional()
			.describe('The command\'s parameter; "default" when it takes none'),
	}),
	run: async (input, env) => {
		const { id, ...command } = input;
		await env.caller.home.command({ ...command, deviceId: id });
		return { text: `送りました: ${input.command}` };
	},
});

const listHomeScenes = defineTool({
	name: "list_home_scenes",
	title: "シーンを見る",
	description:
		"Lists the manual scenes the user made in the SwitchBot app, with the id run_home_scene takes.",
	annotations: { openWorldHint: true, readOnlyHint: true },
	input: z.object({}),
	run: async (_input, env) => ({ scenes: await env.caller.home.scenes() }),
});

const runHomeScene = defineTool({
	name: "run_home_scene",
	title: "シーンを実行",
	description:
		"Runs one of the user's SwitchBot manual scenes and logs it. Several devices may change at once, so say what the scene does when it is not obvious from its name.",
	annotations: { openWorldHint: true },
	input: z.object({ id: z.string().trim().min(1).describe("Scene id") }),
	run: async (input, env) => {
		await env.caller.home.runScene({ sceneId: input.id });
		return { text: "実行しました" };
	},
});

const listHomeEvents = defineTool({
	name: "list_home_events",
	title: "家の機器の記録",
	description:
		"What happened to the devices at home for a date range (inclusive, up to 31 days), newest first, at most 500: changes SwitchBot reported (kind state: opened, locked, motion, temperature…) and commands sent through Mine (kind command). Operations in the SwitchBot app on devices that do not report changes are not recorded. Only the last 90 days are kept.",
	annotations: { readOnlyHint: true },
	input: z.object({
		deviceId: z.string().trim().min(1).optional(),
		from: day,
		to: day.optional(),
	}),
	run: async (input, env) => {
		const range = dayRange(input.from, input.to, env.timeZone);
		if (range.to - range.from > MAX_HOME_EVENT_DAYS * DAY) {
			fail(`The range must be ${MAX_HOME_EVENT_DAYS} days or less`);
		}
		const events = await env.caller.home.events({
			...range,
			deviceId: input.deviceId,
		});
		// Names come from SwitchBot; the log is still useful without them.
		const names = events.length
			? await env.caller.home
					.devices()
					.then(
						(devices) =>
							new Map(devices.map((device) => [device.id, device.name]))
					)
					.catch(() => new Map<string, string>())
			: new Map<string, string>();
		return {
			events: events.map((event) =>
				compact({
					detail: event.detail,
					device: names.get(event.deviceId),
					deviceId: event.deviceId,
					deviceType: event.deviceType,
					kind: event.kind,
					time: formatLocalTime(event.occurredAt, env.timeZone),
				})
			),
		};
	},
});

const MAX_HEART_RATE_POINTS = 120;

function sleepText(sleep: SleepNight, timeZone: string) {
	return compact({
		deepMinutes: sleep.deepMinutes,
		end: formatLocalTime(sleep.end, timeZone),
		lightMinutes: sleep.lightMinutes,
		minutesAsleep: sleep.minutesAsleep,
		minutesAwake: sleep.minutesAwake,
		remMinutes: sleep.remMinutes,
		sessions: sleep.sessions,
		start: formatLocalTime(sleep.start, timeZone),
	});
}

const getHealthSummary = defineTool({
	name: "get_health_summary",
	title: "健康の記録",
	description:
		"The user's Fitbit data per day from Google Health, read live: steps, distanceKm, floors, caloriesKcal, activeZoneMinutes, heart rate (avg/min/max), restingHeartRate, hrvMs, spo2Percent and sleep (the sleep that ended that day: start, end, minutes asleep and awake, deep/light/rem minutes, sessions counts naps). Dates are inclusive, up to 14 days; both default to today. Null means Google Health has nothing for that day yet (the watch syncs through the phone). unavailable lists kinds Google Health refused.",
	annotations: { readOnlyHint: true },
	input: z.object({ from: day.optional(), to: day.optional() }),
	run: async (input, env) => {
		const today = localDay(env.now, env.timeZone);
		const to = input.to ?? input.from ?? today;
		const from = input.from ?? to;
		if (to < from || diffDays(from, to) >= MAX_HEALTH_DAYS) {
			fail(`The range must be ${MAX_HEALTH_DAYS} days or less`);
		}
		const result = await env.caller.health.days({ from, to });
		return compact({
			days: result.days.map((entry) =>
				compact({
					...entry,
					sleep: entry.sleep ? sleepText(entry.sleep, env.timeZone) : null,
				})
			),
			unavailable: result.unavailable.length > 0 ? result.unavailable : null,
		});
	},
});

const listHeartRate = defineTool({
	name: "list_heart_rate",
	title: "心拍の推移",
	description:
		"Heart-rate samples from Google Health for the last few hours (1 to 24, default 1), oldest first: min, max and average, the latest sample with how many minutes ago it was taken, and up to 120 evenly thinned samples. Data arrives when the watch syncs through the phone, so the latest sample can be some minutes old.",
	annotations: { readOnlyHint: true },
	input: z.object({ hours: z.number().int().min(1).max(24).default(1) }),
	run: async (input, env) => {
		const to = env.now;
		const from = to - input.hours * 3_600_000;
		const { complete, samples } = await env.caller.health.heartRate({
			from,
			to,
		});
		const last = samples.at(-1);
		if (!last) {
			return { text: "この時間の心拍はまだ届いていません" };
		}
		const bpms = samples.map((sample) => sample.bpm);
		return compact({
			average: Math.round(
				bpms.reduce((sum, bpm) => sum + bpm, 0) / bpms.length
			),
			count: samples.length,
			latest: {
				bpm: last.bpm,
				minutesAgo: Math.max(0, Math.round((env.now - last.at) / 60_000)),
				time: formatLocalTime(last.at, env.timeZone),
			},
			max: Math.max(...bpms),
			min: Math.min(...bpms),
			partial: complete ? null : true,
			samples: thin(samples, MAX_HEART_RATE_POINTS).map((sample) => ({
				bpm: sample.bpm,
				time: formatLocalTime(sample.at, env.timeZone),
			})),
		});
	},
});

export const TOOLS: Tool[] = [
	listTasks,
	listCompletedTasks,
	addTask,
	updateTask,
	completeTask,
	deleteTask,
	listProjects,
	getTimer,
	startTimerTool,
	stopTimerTool,
	addTimeEntry,
	updateTimeEntry,
	deleteTimeEntry,
	timeReport,
	listEvents,
	addEvent,
	updateEvent,
	deleteEvent,
	reportThread,
	listThreads,
	getLocation,
	listLocations,
	listHomeDevices,
	getHomeDevice,
	controlHomeDevice,
	listHomeScenes,
	runHomeScene,
	listHomeEvents,
	getHealthSummary,
	listHeartRate,
];
