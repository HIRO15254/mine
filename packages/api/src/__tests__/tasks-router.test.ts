import { describe, expect, it } from "vitest";

import { createTestApp, OTHER_USER } from "../testing";

const today = "2026-11-05";

async function setup() {
	const app = await createTestApp();
	return {
		me: app.caller,
		other: await app.callerFor(OTHER_USER),
		sqlite: app.sqlite,
	};
}

describe("project router", () => {
	it("creates a hierarchy and rejects cycles", async () => {
		const { me } = await setup();
		const school = await me.project.create({ name: "大学" });
		const lab = await me.project.create({ name: "研究", parentId: school.id });
		const second = await me.project.create({ name: "仕事", color: "chart-2" });

		expect(await me.project.list()).toMatchObject([
			{ name: "大学", parentId: null, sortOrder: 0 },
			{ name: "研究", parentId: school.id, sortOrder: 0 },
			{ name: "仕事", color: "chart-2", sortOrder: 1 },
		]);
		await expect(
			me.project.update({ id: school.id, parentId: lab.id })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			me.project.update({ id: school.id, parentId: school.id })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			me.project.update({ id: second.id, name: "バイト", parentId: school.id })
		).resolves.toMatchObject({ name: "バイト", parentId: school.id });
		await expect(
			me.project.update({ id: second.id, parentId: null, archived: true })
		).resolves.toMatchObject({ archived: true, parentId: null });
		// Nothing to change is not an error.
		await expect(me.project.update({ id: second.id })).resolves.toMatchObject({
			archived: true,
			name: "バイト",
		});
	});

	it("keeps a project that has tracked time, here or in a subproject", async () => {
		const { me } = await setup();
		const school = await me.project.create({ name: "大学" });
		const lab = await me.project.create({ name: "研究", parentId: school.id });
		const entry = await me.time.create({
			endedAt: 7_200_000,
			projectId: lab.id,
			startedAt: 3_600_000,
		});

		await expect(me.project.delete({ id: school.id })).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(await me.project.list()).toHaveLength(2);

		await me.time.delete({ id: entry.id });
		await me.project.delete({ id: school.id });
		expect(await me.project.list()).toEqual([]);
	});

	it("moves tasks to the inbox when their project is deleted", async () => {
		const { me } = await setup();
		const school = await me.project.create({ name: "大学" });
		const lab = await me.project.create({ name: "研究", parentId: school.id });
		const created = await me.task.create({ title: "論文", projectId: lab.id });

		await me.project.delete({ id: school.id });

		expect(await me.project.list()).toEqual([]);
		const inbox = await me.task.list({ today, view: "inbox" });
		expect(inbox.map((t) => t.id)).toEqual([created.id]);
	});

	it("keeps users apart", async () => {
		const { me, other } = await setup();
		const mine = await me.project.create({ name: "大学" });

		expect(await other.project.list()).toEqual([]);
		await expect(other.project.delete({ id: mine.id })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(
			other.project.create({ name: "x", parentId: mine.id })
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			other.task.create({ title: "x", projectId: mine.id })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});
});

describe("label router", () => {
	it("creates, renames and deletes labels with unique names", async () => {
		const { me, other } = await setup();
		const pc = await me.label.create({ name: "@PC" });
		await me.label.create({ name: "next" });

		await expect(me.label.create({ name: "@PC" })).rejects.toMatchObject({
			code: "CONFLICT",
		});
		// Lookups ignore case, so a name that differs only in case is taken too.
		await expect(me.label.create({ name: "@pc" })).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await expect(
			me.label.update({ id: pc.id, name: "NEXT" })
		).rejects.toMatchObject({
			code: "CONFLICT",
		});
		await expect(me.label.update({ id: pc.id, name: "@pc" })).resolves.toEqual({
			id: pc.id,
			name: "@pc",
		});
		await me.label.update({ id: pc.id, name: "@PC" });
		await expect(other.label.create({ name: "@PC" })).resolves.toBeDefined();
		await expect(
			me.label.update({ id: pc.id, name: "next" })
		).rejects.toMatchObject({ code: "CONFLICT" });
		await expect(me.label.update({ id: pc.id, name: "@PC" })).resolves.toEqual({
			id: pc.id,
			name: "@PC",
		});
		await expect(
			other.label.update({ id: pc.id, name: "x" })
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(other.label.delete({ id: pc.id })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await me.label.delete({ id: pc.id });
		expect((await me.label.list()).map((l) => l.name)).toEqual(["next"]);
	});
});

describe("task router", () => {
	it("places a task at a time on its scheduled day", async () => {
		const { me } = await setup();
		const created = await me.task.create({
			scheduledDate: today,
			scheduledTime: "09:30",
			title: "レポート",
		});
		expect(created).toMatchObject({ scheduledTime: "09:30" });

		await expect(
			me.task.update({ id: created.id, scheduledTime: "25:00" })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			me.task.update({ id: created.id, scheduledTime: "13:15" })
		).resolves.toMatchObject({ scheduledDate: today, scheduledTime: "13:15" });
		// Taking the day away takes the time with it.
		await expect(
			me.task.update({ id: created.id, scheduledDate: null })
		).resolves.toMatchObject({ scheduledDate: null, scheduledTime: null });
		// A time without a day is not kept.
		await expect(
			me.task.create({ scheduledTime: "10:00", title: "x" })
		).resolves.toMatchObject({ scheduledTime: null });
	});

	it("creates tasks with labels and lists them by view", async () => {
		const { me, other } = await setup();
		const next = await me.label.create({ name: "next" });
		const pc = await me.label.create({ name: "@PC" });
		const school = await me.project.create({ name: "大学" });

		const report = await me.task.create({
			deadline: "2026-11-10",
			labelIds: [pc.id, next.id, pc.id],
			priority: 1,
			projectId: school.id,
			startDate: "2026-11-01",
			title: "レポート",
		});
		await me.task.create({ scheduledDate: today, title: "買い物" });
		await me.task.create({ deadline: "2026-11-12", title: "申請" });
		await me.task.create({
			labelIds: [next.id],
			startDate: "2026-11-06",
			title: "まだ早い",
		});

		expect(report).toMatchObject({
			labels: [
				{ id: next.id, name: "next" },
				{ id: pc.id, name: "@PC" },
			],
			note: "",
			priority: 1,
			recurrence: null,
		});
		const titles = async (view: "today" | "inbox" | "upcoming" | "open") =>
			(await me.task.list({ today, view })).map((t) => t.title);
		expect(await titles("today")).toEqual(["レポート", "買い物"]);
		expect(await titles("inbox")).toEqual(["買い物", "申請", "まだ早い"]);
		expect(await titles("upcoming")).toEqual(["レポート", "申請"]);
		expect(
			(await me.task.list({ projectId: school.id, today, view: "open" })).length
		).toBe(1);
		expect(await other.task.list({ today, view: "open" })).toEqual([]);
		await expect(
			me.task.create({ labelIds: ["nope"], title: "x" })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			me.task.create({ scheduledDate: "2026-13-01", title: "x" })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
	});

	it("updates fields, labels and recurrence", async () => {
		const { me, other } = await setup();
		const pc = await me.label.create({ name: "@PC" });
		const created = await me.task.create({ labelIds: [pc.id], title: "a" });

		const updated = await me.task.update({
			estimateMinutes: 30,
			id: created.id,
			labelIds: [],
			note: "メモ",
			recurrence: { basis: "schedule", interval: 1, unit: "week" },
			scheduledDate: today,
			title: "b",
		});

		expect(updated).toMatchObject({
			estimateMinutes: 30,
			labels: [],
			note: "メモ",
			recurrence: { unit: "week" },
			scheduledDate: today,
			title: "b",
		});
		const cleared = await me.task.update({
			id: created.id,
			recurrence: null,
			scheduledDate: null,
		});
		expect(cleared).toMatchObject({ recurrence: null, scheduledDate: null });
		await expect(
			other.task.update({ id: created.id, title: "x" })
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("completes and restores a one-off task", async () => {
		const { me } = await setup();
		const created = await me.task.create({ scheduledDate: today, title: "a" });

		const done = await me.task.complete({ id: created.id, today });
		expect(done.recurring).toBe(false);
		expect(done.task.completedAt).toBeInstanceOf(Date);
		expect(await me.task.list({ today, view: "open" })).toEqual([]);
		expect((await me.task.completed({})).map((t) => t.id)).toEqual([
			created.id,
		]);
		await expect(
			me.task.complete({ id: created.id, today })
		).resolves.toMatchObject({ recurring: false });

		const restored = await me.task.uncomplete({ id: created.id });
		expect(restored.completedAt).toBeNull();
		await expect(me.task.uncomplete({ id: created.id })).resolves.toMatchObject(
			{
				completedAt: null,
			}
		);
	});

	it("moves a recurring task forward and can undo it", async () => {
		const { me, sqlite } = await setup();
		const created = await me.task.create({
			deadline: "2026-11-06",
			recurrence: { basis: "schedule", interval: 1, unit: "week" },
			scheduledDate: today,
			title: "週報",
		});

		const done = await me.task.complete({ id: created.id, today });

		expect(done.recurring).toBe(true);
		expect(done.task).toMatchObject({
			completedAt: null,
			deadline: "2026-11-13",
			scheduledDate: "2026-11-12",
		});
		const count = () =>
			(
				sqlite.prepare("select count(*) as n from task_completion").get() as {
					n: number;
				}
			).n;
		expect(count()).toBe(1);

		const undone = await me.task.uncomplete({ id: created.id });
		expect(undone).toMatchObject({
			deadline: "2026-11-06",
			scheduledDate: today,
		});
		expect(count()).toBe(0);
	});

	it("lists completions newest first, each round of a recurring task", async () => {
		const app = await createTestApp({ now: Date.UTC(2026, 10, 5, 1) });
		const me = app.caller;
		const other = await app.callerFor(OTHER_USER);
		const weekly = await me.task.create({
			recurrence: { basis: "schedule", interval: 1, unit: "week" },
			scheduledDate: today,
			title: "週報",
		});
		const once = await me.task.create({ deadline: today, title: "提出" });
		await other.task.complete({
			id: (await other.task.create({ title: "他人" })).id,
			today,
		});

		await me.task.complete({ id: weekly.id, today });
		app.clock.now += 60_000;
		await me.task.complete({ id: once.id, today });
		app.clock.now += 60_000;
		await me.task.complete({ id: weekly.id, today: "2026-11-12" });

		const all = await me.task.completions({});
		expect(
			all.items.map((item) => [
				item.task.title,
				item.scheduledDate,
				item.undoable,
			])
		).toEqual([
			["週報", "2026-11-12", true],
			["提出", null, true],
			["週報", today, false],
		]);
		expect(all.items[1]).toMatchObject({ deadline: today });
		expect(all.items[0]?.completedAt).toEqual(
			new Date(Date.UTC(2026, 10, 5, 1, 2))
		);
		expect(all.nextCursor).toBeNull();

		const first = await me.task.completions({ limit: 2 });
		expect(first.items).toHaveLength(2);
		const rest = await me.task.completions({
			cursor: first.nextCursor,
			limit: 2,
		});
		expect(rest.items.map((item) => item.scheduledDate)).toEqual([today]);
		expect(rest.nextCursor).toBeNull();

		const window = await me.task.completions({
			since: Date.UTC(2026, 10, 5, 1, 1),
			until: Date.UTC(2026, 10, 5, 1, 2),
		});
		expect(window.items.map((item) => item.task.title)).toEqual(["提出"]);

		// Undoing the latest round makes the one before it the latest.
		await me.task.uncomplete({ id: weekly.id });
		expect(
			(await me.task.completions({})).items.map((item) => item.undoable)
		).toEqual([true, true]);
	});

	it("pages completions made in the same second without losing one", async () => {
		const app = await createTestApp({ now: Date.UTC(2026, 10, 5, 1) });
		const me = app.caller;
		for (const title of ["a", "b", "c"]) {
			await me.task.complete({
				id: (await me.task.create({ title })).id,
				today,
			});
		}
		const seen: string[] = [];
		let cursor: { completedAt: number; id: string } | null = null;
		do {
			const page = await me.task.completions({ cursor, limit: 1 });
			seen.push(...page.items.map((item) => item.task.title));
			cursor = page.nextCursor;
		} while (cursor);
		expect(seen.sort()).toEqual(["a", "b", "c"]);
	});

	it("keeps a monthly task on its day after a short month", async () => {
		const { me } = await setup();
		const created = await me.task.create({
			recurrence: { basis: "schedule", interval: 1, unit: "month" },
			scheduledDate: "2027-01-31",
			title: "家賃",
		});

		const february = await me.task.complete({
			id: created.id,
			today: "2027-01-31",
		});
		expect(february.task).toMatchObject({
			recurrence: { dayOfMonth: 31 },
			scheduledDate: "2027-02-28",
		});
		const march = await me.task.complete({
			id: created.id,
			today: "2027-02-28",
		});
		expect(march.task.scheduledDate).toBe("2027-03-31");
	});

	it("completes once when the same request arrives twice", async () => {
		const { me, sqlite } = await setup();
		const once = await me.task.create({ title: "一度きり" });
		const weekly = await me.task.create({
			recurrence: { basis: "schedule", interval: 1, unit: "week" },
			scheduledDate: today,
			title: "週報",
		});

		await Promise.all([
			me.task.complete({ id: once.id, today }),
			me.task.complete({ id: once.id, today }),
			me.task.complete({ id: weekly.id, today }),
			me.task.complete({ id: weekly.id, today }),
		]);

		expect(
			sqlite.prepare("select count(*) as n from task_completion").get()
		).toEqual({ n: 2 });
		const [next] = await me.task.list({ today: "2026-11-12", view: "today" });
		expect(next).toMatchObject({ id: weekly.id, scheduledDate: "2026-11-12" });
	});

	it("writes nothing when a label is not the user's", async () => {
		const { me, other } = await setup();
		const theirs = await other.label.create({ name: "他人" });
		const mine = await me.label.create({ name: "自分" });

		await expect(
			me.task.create({ labelIds: [theirs.id], title: "作れない" })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(await me.task.list({ today, view: "inbox" })).toEqual([]);

		const created = await me.task.create({ labelIds: [mine.id], title: "元" });
		await expect(
			me.task.update({ id: created.id, labelIds: [theirs.id], title: "変更" })
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		const [kept] = await me.task.list({ today, view: "inbox" });
		expect(kept).toMatchObject({ labels: [{ name: "自分" }], title: "元" });
	});

	it("deletes only the owner's tasks", async () => {
		const { me, other } = await setup();
		const created = await me.task.create({ title: "a" });

		await expect(other.task.delete({ id: created.id })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await me.task.delete({ id: created.id });
		expect(await me.task.list({ today, view: "open" })).toEqual([]);
	});
});

describe("task.doneInRange", () => {
	it("lists each completed occurrence planned at a time, on its own day", async () => {
		const { me, other, sqlite } = await setup();
		const once = await me.task.create({
			scheduledDate: "2026-11-05",
			scheduledTime: "09:30",
			title: "提出",
		});
		const daily = await me.task.create({
			recurrence: { basis: "schedule", interval: 1, unit: "day" },
			scheduledDate: "2026-11-05",
			scheduledTime: "07:00",
			title: "ランニング",
		});
		const untimed = await me.task.create({
			scheduledDate: "2026-11-05",
			title: "時刻なし",
		});
		const open = await me.task.create({
			scheduledDate: "2026-11-05",
			scheduledTime: "12:00",
			title: "未完了",
		});
		const theirs = await other.task.create({
			scheduledDate: "2026-11-05",
			scheduledTime: "10:00",
			title: "他人",
		});
		for (const id of [once.id, daily.id, daily.id, untimed.id]) {
			await me.task.complete({ id, today });
		}
		await other.task.complete({ id: theirs.id, today });
		// A completion logged before its time was recorded uses the task's time.
		sqlite.exec(
			`update task_completion set scheduled_time = null where scheduled_date = '2026-11-06'`
		);

		const done = await me.task.doneInRange({
			from: "2026-11-05",
			to: "2026-11-06",
		});

		expect(done.map((item) => [item.day, item.time, item.task.title])).toEqual([
			["2026-11-05", "07:00", "ランニング"],
			["2026-11-05", "09:30", "提出"],
			["2026-11-06", "07:00", "ランニング"],
		]);
		expect(done[1]?.task.completedAt).not.toBeNull();
		expect(done.map((item) => item.task.id)).not.toContain(open.id);
		await expect(
			me.task.doneInRange({ from: "2026-11-07", to: "2026-11-08" })
		).resolves.toEqual([]);

		// Undoing a completion takes it off the calendar.
		await me.task.uncomplete({ id: once.id });
		const after = await me.task.doneInRange({
			from: "2026-11-05",
			to: "2026-11-05",
		});
		expect(after.map((item) => item.task.title)).toEqual(["ランニング"]);
	});
});
