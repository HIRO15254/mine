import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => import("../../../__tests__/test-api"));

import { freezeNow, NOW, TODAY } from "../../../__tests__/clock";
import { renderWithQuery } from "../../../__tests__/render";
import { api } from "../../../__tests__/test-api";
import { CompletedTasks } from "../completed-tasks";

const YESTERDAY = "2026-11-09";
const HOUR = 3_600_000;

async function show(onOpen = vi.fn()) {
	renderWithQuery(
		<>
			<CompletedTasks
				onOpen={onOpen}
				projects={await api.client.project.list.query()}
				today={TODAY}
			/>
			<Toaster />
		</>
	);
	return onOpen;
}

describe("CompletedTasks", () => {
	beforeEach(async () => {
		await api.reset();
		freezeNow();
	});

	it("lists completions by day, each round of a recurring task", async () => {
		const home = await api.caller.project.create({ name: "家" });
		const weekly = await api.caller.task.create({
			recurrence: { basis: "schedule", interval: 1, unit: "week" },
			scheduledDate: YESTERDAY,
			title: "ゴミ出し",
		});
		api.clock.now = NOW - 24 * HOUR;
		await api.caller.task.complete({ id: weekly.id, today: YESTERDAY });
		api.clock.now = NOW - HOUR;
		const once = await api.caller.task.create({
			projectId: home.id,
			title: "牛乳を買う",
		});
		await api.caller.task.complete({ id: once.id, today: TODAY });

		const onOpen = await show();

		const today = await screen.findByRole("region", { name: "今日" });
		expect(within(today).getByText("牛乳を買う")).toBeVisible();
		expect(within(today).getByText("13:20")).toBeVisible();
		expect(within(today).getByText("家")).toBeVisible();
		const yesterday = screen.getByRole("region", { name: "昨日" });
		expect(within(yesterday).getByText("ゴミ出し")).toBeVisible();
		// The heading, and the day the round was planned for (not the next one).
		expect(within(yesterday).getAllByText("昨日")).toHaveLength(2);

		await userEvent.click(screen.getByText("牛乳を買う"));
		expect(onOpen).toHaveBeenCalledWith(
			expect.objectContaining({ id: once.id })
		);
	});

	it("puts the latest completion back, but not an earlier round", async () => {
		const weekly = await api.caller.task.create({
			recurrence: { basis: "schedule", interval: 1, unit: "week" },
			scheduledDate: "2026-11-03",
			title: "週報",
		});
		api.clock.now = NOW - 48 * HOUR;
		await api.caller.task.complete({ id: weekly.id, today: "2026-11-08" });
		api.clock.now = NOW - HOUR;
		await api.caller.task.complete({ id: weekly.id, today: TODAY });

		await show();

		const buttons = await screen.findAllByRole("button", {
			name: "「週報」を未完了に戻す",
		});
		expect(buttons).toHaveLength(1);
		await userEvent.click(buttons[0] as HTMLElement);

		expect(await screen.findByText("未完了に戻しました")).toBeVisible();
		const task = (
			await api.caller.task.list({ today: TODAY, view: "open" })
		)[0];
		expect(task?.scheduledDate).toBe("2026-11-10");
		// The earlier round is now the latest, and can be put back in turn.
		expect(
			await screen.findByRole("button", { name: "「週報」を未完了に戻す" })
		).toBeVisible();
	});

	it("keeps the row when the server refuses", async () => {
		const once = await api.caller.task.create({ title: "本を返す" });
		await api.caller.task.complete({ id: once.id, today: TODAY });
		api.fail("task.uncomplete");

		await show();
		await userEvent.click(
			await screen.findByRole("button", { name: "「本を返す」を未完了に戻す" })
		);

		expect(await screen.findByText("未完了に戻せませんでした")).toBeVisible();
		expect(screen.getByText("本を返す")).toBeVisible();
	});

	it("loads older completions on demand", async () => {
		for (let index = 0; index < 51; index += 1) {
			api.clock.now = NOW - (index + 1) * HOUR;
			const task = await api.caller.task.create({ title: `タスク${index}` });
			await api.caller.task.complete({ id: task.id, today: TODAY });
		}

		await show();

		expect(await screen.findByText("タスク0")).toBeVisible();
		expect(screen.queryByText("タスク50")).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "さらに表示" }));
		expect(await screen.findByText("タスク50")).toBeVisible();
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "さらに表示" })
			).not.toBeInTheDocument()
		);
	});

	it("says when nothing has been completed", async () => {
		await show();

		expect(
			await screen.findByText("完了したタスクはまだありません")
		).toBeVisible();
	});
});
