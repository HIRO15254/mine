import { label, task, taskCompletion, taskLabel } from "@mine/db/schema/tasks";
import { TRPCError } from "@trpc/server";
import {
	and,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	or,
	sql,
} from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../context";
import { protectedProcedure, router } from "../index";
import { assertProject } from "../projects/owned";
import {
	advanceDates,
	anchorDay,
	parseRecurrence,
	pinDayOfMonth,
	serializeRecurrence,
} from "../tasks/recurrence";
import { dayKey, taskFields } from "../tasks/schema";
import { compareTasks, inView, TASK_VIEWS } from "../tasks/views";

type Db = Pick<Context, "db">;

type TaskRow = typeof task.$inferSelect;

function toTask(row: TaskRow, labels: Array<{ id: string; name: string }>) {
	return {
		completedAt: row.completedAt,
		createdAt: row.createdAt,
		deadline: row.deadline,
		estimateMinutes: row.estimateMinutes,
		id: row.id,
		labels,
		note: row.note,
		priority: row.priority,
		projectId: row.projectId,
		recurrence: parseRecurrence(row.recurrence),
		scheduledDate: row.scheduledDate,
		scheduledTime: row.scheduledTime,
		startDate: row.startDate,
		title: row.title,
	};
}

export type Task = ReturnType<typeof toTask>;

async function labelsByTask(ctx: Db, userId: string) {
	const rows = await ctx.db
		.select({ id: label.id, name: label.name, taskId: taskLabel.taskId })
		.from(taskLabel)
		.innerJoin(label, eq(label.id, taskLabel.labelId))
		.where(eq(label.userId, userId))
		.orderBy(label.sortOrder, label.name);
	const byTask = new Map<string, Array<{ id: string; name: string }>>();
	for (const row of rows) {
		const list = byTask.get(row.taskId) ?? [];
		list.push({ id: row.id, name: row.name });
		byTask.set(row.taskId, list);
	}
	return byTask;
}

async function findTask(ctx: Db, userId: string, id: string) {
	const [row] = await ctx.db
		.select()
		.from(task)
		.where(and(eq(task.id, id), eq(task.userId, userId)))
		.limit(1);
	if (!row) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Task not found" });
	}
	return row;
}

async function loadTask(ctx: Db, userId: string, id: string): Promise<Task> {
	const row = await findTask(ctx, userId, id);
	return toTask(row, (await labelsByTask(ctx, userId)).get(id) ?? []);
}

/** The distinct label ids, once all of them are known to be the user's. */
async function ownedLabelIds(ctx: Db, userId: string, labelIds: string[]) {
	const unique = [...new Set(labelIds)];
	if (unique.length > 0) {
		const owned = await ctx.db
			.select({ id: label.id })
			.from(label)
			.where(and(eq(label.userId, userId), inArray(label.id, unique)));
		if (owned.length !== unique.length) {
			throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown label" });
		}
	}
	return unique;
}

function attachLabels(ctx: Db, taskId: string, labelIds: string[]) {
	return ctx.db
		.insert(taskLabel)
		.values(labelIds.map((labelId) => ({ labelId, taskId })));
}

/** The order that makes a task's latest completion come first. */
const LATEST_FIRST = [
	desc(taskCompletion.completedAt),
	desc(taskCompletion.id),
] as const;

/** The id of each task's latest completion: the one `uncomplete` would undo. */
async function latestCompletions(ctx: Db, taskIds: string[]) {
	const latest = new Map<string, string>();
	if (taskIds.length === 0) {
		return latest;
	}
	const rows = await ctx.db
		.select({ id: taskCompletion.id, taskId: taskCompletion.taskId })
		.from(taskCompletion)
		.where(inArray(taskCompletion.taskId, taskIds))
		.orderBy(...LATEST_FIRST);
	for (const row of rows) {
		if (!latest.has(row.taskId)) {
			latest.set(row.taskId, row.id);
		}
	}
	return latest;
}

export const taskRouter = router({
	list: protectedProcedure
		.input(
			z.object({
				projectId: z.string().min(1).optional(),
				today: dayKey,
				view: z.enum(TASK_VIEWS),
			})
		)
		.query(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			const conditions = [eq(task.userId, userId), isNull(task.completedAt)];
			if (input.projectId) {
				conditions.push(eq(task.projectId, input.projectId));
			}
			const [rows, labels] = await Promise.all([
				ctx.db
					.select()
					.from(task)
					.where(and(...conditions)),
				labelsByTask(ctx, userId),
			]);
			return rows
				.map((row) => toTask(row, labels.get(row.id) ?? []))
				.filter((item) => inView(item, input.view, input.today))
				.sort(compareTasks);
		}),

	completed: protectedProcedure
		.input(z.object({ limit: z.number().int().min(1).max(200).default(50) }))
		.query(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			const [rows, labels] = await Promise.all([
				ctx.db
					.select()
					.from(task)
					.where(and(eq(task.userId, userId), isNotNull(task.completedAt)))
					.orderBy(desc(task.completedAt))
					.limit(input.limit),
				labelsByTask(ctx, userId),
			]);
			return rows.map((row) => toTask(row, labels.get(row.id) ?? []));
		}),

	/**
	 * Completed occurrences, newest first: one row per completion, so each
	 * round of a recurring task is listed with the dates it had. `undoable`
	 * marks the row `uncomplete` would undo, the task's latest completion.
	 */
	completions: protectedProcedure
		.input(
			z.object({
				cursor: z
					.object({ completedAt: z.number().int(), id: z.string().min(1) })
					.nullish(),
				limit: z.number().int().min(1).max(200).default(50),
				/** Epoch ms: only completions at or after this instant. */
				since: z.number().int().optional(),
				/** Epoch ms: only completions before this instant. */
				until: z.number().int().optional(),
			})
		)
		.query(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			const conditions = [eq(task.userId, userId)];
			if (input.cursor) {
				const at = new Date(input.cursor.completedAt);
				const after = or(
					lt(taskCompletion.completedAt, at),
					and(
						eq(taskCompletion.completedAt, at),
						lt(taskCompletion.id, input.cursor.id)
					)
				);
				if (after) {
					conditions.push(after);
				}
			}
			if (input.since !== undefined) {
				conditions.push(gte(taskCompletion.completedAt, new Date(input.since)));
			}
			if (input.until !== undefined) {
				conditions.push(lt(taskCompletion.completedAt, new Date(input.until)));
			}
			const rows = await ctx.db
				.select({ completion: taskCompletion, task })
				.from(taskCompletion)
				.innerJoin(task, eq(task.id, taskCompletion.taskId))
				.where(and(...conditions))
				.orderBy(desc(taskCompletion.completedAt), desc(taskCompletion.id))
				.limit(input.limit + 1);
			const page = rows.slice(0, input.limit);
			const taskIds = [...new Set(page.map((row) => row.task.id))];
			const [labels, latest] = await Promise.all([
				labelsByTask(ctx, userId),
				latestCompletions(ctx, taskIds),
			]);
			const items = page.map(({ completion, task: row }) => ({
				completedAt: completion.completedAt,
				deadline: completion.deadline,
				id: completion.id,
				scheduledDate: completion.scheduledDate,
				startDate: completion.startDate,
				task: toTask(row, labels.get(row.id) ?? []),
				undoable: latest.get(row.id) === completion.id,
			}));
			const last = page.at(-1);
			return {
				items,
				nextCursor:
					rows.length > input.limit && last
						? {
								completedAt: last.completion.completedAt.getTime(),
								id: last.completion.id,
							}
						: null,
			};
		}),

	/**
	 * Completed occurrences planned at a time on a day from `from` to `to`
	 * (inclusive), for the calendar: one per completion, so each done
	 * occurrence of a recurring task shows on its own day.
	 */
	doneInRange: protectedProcedure
		.input(z.object({ from: dayKey, to: dayKey }))
		.query(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			const time = sql<
				string | null
			>`coalesce(${taskCompletion.scheduledTime}, ${task.scheduledTime})`;
			const [rows, labels] = await Promise.all([
				ctx.db
					.select({
						completedAt: taskCompletion.completedAt,
						day: taskCompletion.scheduledDate,
						id: taskCompletion.id,
						task,
						time,
					})
					.from(taskCompletion)
					.innerJoin(task, eq(task.id, taskCompletion.taskId))
					.where(
						and(
							eq(task.userId, userId),
							gte(taskCompletion.scheduledDate, input.from),
							lte(taskCompletion.scheduledDate, input.to),
							isNotNull(time)
						)
					)
					.orderBy(taskCompletion.scheduledDate, time),
				labelsByTask(ctx, userId),
			]);
			return rows.flatMap((row) =>
				row.day && row.time
					? [
							{
								completedAt: row.completedAt.getTime(),
								day: row.day,
								id: row.id,
								task: toTask(row.task, labels.get(row.task.id) ?? []),
								time: row.time,
							},
						]
					: []
			);
		}),

	create: protectedProcedure
		.input(z.object(taskFields))
		.mutation(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			// Everything is checked before the first write, and the writes go in
			// one transaction, so a bad label cannot leave half a task behind.
			if (input.projectId) {
				await assertProject(ctx, userId, input.projectId);
			}
			const labelIds = await ownedLabelIds(ctx, userId, input.labelIds ?? []);
			const id = crypto.randomUUID();
			const insert = ctx.db.insert(task).values({
				deadline: input.deadline ?? null,
				estimateMinutes: input.estimateMinutes ?? null,
				id,
				note: input.note ?? "",
				priority: input.priority ?? 4,
				projectId: input.projectId ?? null,
				recurrence: serializeRecurrence(input.recurrence ?? null),
				scheduledDate: input.scheduledDate ?? null,
				scheduledTime: input.scheduledDate
					? (input.scheduledTime ?? null)
					: null,
				startDate: input.startDate ?? null,
				title: input.title,
				userId,
			});
			if (labelIds.length > 0) {
				await ctx.db.batch([insert, attachLabels(ctx, id, labelIds)]);
			} else {
				await insert;
			}
			return loadTask(ctx, userId, id);
		}),

	update: protectedProcedure
		.input(
			z.object({
				...taskFields,
				id: z.string().min(1),
				title: taskFields.title.optional(),
			})
		)
		.mutation(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			await findTask(ctx, userId, input.id);
			if (input.projectId) {
				await assertProject(ctx, userId, input.projectId);
			}
			const { id, labelIds, recurrence, ...fields } = input;
			const labels = labelIds && (await ownedLabelIds(ctx, userId, labelIds));
			const changes = Object.fromEntries(
				Object.entries(fields).filter(([, value]) => value !== undefined)
			);
			if (fields.scheduledDate === null) {
				changes.scheduledTime = null;
			}
			if (recurrence !== undefined) {
				changes.recurrence = serializeRecurrence(recurrence);
			}
			const writes = [
				...(Object.keys(changes).length > 0
					? [
							ctx.db
								.update(task)
								.set(changes)
								.where(and(eq(task.id, id), eq(task.userId, userId))),
						]
					: []),
				...(labels
					? [ctx.db.delete(taskLabel).where(eq(taskLabel.taskId, id))]
					: []),
				...(labels?.length ? [attachLabels(ctx, id, labels)] : []),
			];
			const [first, ...rest] = writes;
			if (first) {
				await ctx.db.batch([first, ...rest]);
			}
			return loadTask(ctx, userId, id);
		}),

	/** Completes the task, or moves a recurring task to its next occurrence. */
	complete: protectedProcedure
		.input(z.object({ id: z.string().min(1), today: dayKey }))
		.mutation(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			const row = await findTask(ctx, userId, input.id);
			if (row.completedAt) {
				return { recurring: false, task: await loadTask(ctx, userId, row.id) };
			}
			const now = new Date(ctx.now());
			const parsed = parseRecurrence(row.recurrence);
			const rule = parsed && pinDayOfMonth(parsed, anchorDay(row, input.today));
			// Both writes apply only while the task is as it was read, so a
			// repeated request cannot complete it twice or skip an occurrence.
			const asRead = and(
				eq(task.id, row.id),
				isNull(task.completedAt),
				sql`${task.startDate} is ${row.startDate}`,
				sql`${task.scheduledDate} is ${row.scheduledDate}`,
				sql`${task.deadline} is ${row.deadline}`
			);
			await ctx.db.batch([
				ctx.db.insert(taskCompletion).select(
					ctx.db
						.select({
							id: sql<string>`${crypto.randomUUID()}`.as("id"),
							taskId: task.id,
							completedAt: sql<Date>`${Math.floor(now.getTime() / 1000)}`.as(
								"completed_at"
							),
							startDate: task.startDate,
							scheduledDate: task.scheduledDate,
							deadline: task.deadline,
							scheduledTime: task.scheduledTime,
						})
						.from(task)
						.where(asRead)
				),
				ctx.db
					.update(task)
					.set(
						rule
							? {
									...advanceDates(rule, row, input.today),
									recurrence: serializeRecurrence(rule),
								}
							: { completedAt: now }
					)
					.where(asRead),
			]);
			return {
				recurring: rule !== null,
				task: await loadTask(ctx, userId, row.id),
			};
		}),

	/** Undoes the most recent completion, restoring a recurring task's dates. */
	uncomplete: protectedProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			const row = await findTask(ctx, userId, input.id);
			const [last] = await ctx.db
				.select()
				.from(taskCompletion)
				.where(eq(taskCompletion.taskId, row.id))
				.orderBy(...LATEST_FIRST)
				.limit(1);
			if (!last) {
				return loadTask(ctx, userId, row.id);
			}
			await ctx.db.batch([
				ctx.db
					.update(task)
					.set(
						row.completedAt
							? { completedAt: null }
							: {
									deadline: last.deadline,
									scheduledDate: last.scheduledDate,
									startDate: last.startDate,
								}
					)
					.where(eq(task.id, row.id)),
				ctx.db.delete(taskCompletion).where(eq(taskCompletion.id, last.id)),
			]);
			return loadTask(ctx, userId, row.id);
		}),

	delete: protectedProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const userId = ctx.session.user.id;
			await findTask(ctx, userId, input.id);
			await ctx.db
				.delete(task)
				.where(and(eq(task.id, input.id), eq(task.userId, userId)));
			return { id: input.id };
		}),
});
