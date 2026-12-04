import {
	IconAlertTriangle,
	IconCalendarEvent,
	IconCheck,
	IconClockCheck,
	IconHistory,
	IconRepeat,
} from "@tabler/icons-react";
import type { CSSProperties } from "react";
import { useMemo } from "react";

import { EmptyState } from "@/components/app-shell/empty-state";
import { LoadingBlock } from "@/components/app-shell/loading-block";
import { Button } from "@/components/ui/button/button";
import { formatClock } from "@/lib/calendar-time";
import {
	type Completion,
	formatDay,
	formatRecurrence,
	groupCompletions,
	type Project,
	type Task,
} from "@/lib/tasks";
import { cn } from "@/lib/utils";

import { ProjectName } from "./project-name";
import { useCompletions, useUncompleteTask } from "./use-tasks";

/**
 * The 完了 tab of the task screen: what was done, by day, newest first. Each
 * round of a recurring task is its own row; only a task's latest completion
 * can be put back.
 */
export function CompletedTasks({
	onOpen,
	projects,
	today,
}: {
	onOpen: (task: Task) => void;
	projects: Project[];
	today: string;
}) {
	const completions = useCompletions();
	const uncomplete = useUncompleteTask();
	const groups = useMemo(
		() =>
			groupCompletions(
				completions.data?.pages.flatMap((page) => page.items) ?? [],
				today
			),
		[completions.data, today]
	);

	if (completions.isPending) {
		return <LoadingBlock />;
	}
	if (completions.isError) {
		return (
			<EmptyState
				description="完了したタスクを読み込めませんでした"
				icon={IconAlertTriangle}
			/>
		);
	}
	if (groups.length === 0) {
		return (
			<EmptyState
				description="完了したタスクはまだありません"
				icon={IconHistory}
			/>
		);
	}
	return (
		<div className="flex flex-col gap-4">
			{groups.map((group) => (
				<section
					aria-label={group.title}
					className="flex flex-col"
					key={group.key}
				>
					<h2 className="m-0 flex items-baseline gap-2 border-border border-b px-2 pb-1.5 font-semibold text-sm">
						{group.title}
						<span className="font-normal text-muted-foreground text-xs">
							{group.items.length}
						</span>
					</h2>
					<ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
						{group.items.map((item) => (
							<li key={item.id}>
								<CompletedRow
									item={item}
									onOpen={onOpen}
									onUncomplete={(task) => uncomplete.mutate({ id: task.id })}
									projects={projects}
									today={today}
								/>
							</li>
						))}
					</ul>
				</section>
			))}
			{completions.hasNextPage && (
				<Button
					className="self-center"
					disabled={completions.isFetchingNextPage}
					onClick={() => completions.fetchNextPage()}
					type="button"
					variant="secondary"
				>
					{completions.isFetchingNextPage ? "読み込み中" : "さらに表示"}
				</Button>
			)}
		</div>
	);
}

function CompletedRow({
	item,
	onOpen,
	onUncomplete,
	projects,
	today,
}: {
	item: Completion;
	onOpen: (task: Task) => void;
	onUncomplete: (task: Task) => void;
	projects: Project[];
	today: string;
}) {
	const { task } = item;
	const project = projects.find((p) => p.id === task.projectId);
	const check = (
		<IconCheck aria-hidden className="size-3 text-background" stroke={3} />
	);
	const circle =
		"mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px] border-muted-foreground bg-muted-foreground p-0";
	return (
		<div className="flex min-h-[var(--m-list-row)] items-start gap-2.5 rounded-md px-2 desk:py-2.5 py-3">
			{item.undoable ? (
				<button
					aria-label={`「${task.title}」を未完了に戻す`}
					className={cn(
						circle,
						"cursor-pointer outline-none transition-transform duration-200 ease-[var(--ease-spring)] hover:scale-110 focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)]"
					)}
					onClick={() => onUncomplete(task)}
					style={
						project
							? ({
									backgroundColor: `var(--${project.color})`,
									borderColor: `var(--${project.color})`,
								} as CSSProperties)
							: undefined
					}
					title="未完了に戻す"
					type="button"
				>
					{check}
				</button>
			) : (
				<span className={cn(circle, "opacity-50")}>{check}</span>
			)}
			<button
				className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 border-0 bg-transparent p-0 text-left text-foreground outline-none focus-visible:shadow-[0_0_0_2px_var(--ring)]"
				onClick={() => onOpen(task)}
				type="button"
			>
				<span className="desk:text-sm text-[length:var(--m-text-body)] text-muted-foreground leading-5 line-through decoration-muted-foreground/60">
					{task.title}
				</span>
				<span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-muted-foreground text-xs">
					<span className="inline-flex items-center gap-1">
						<IconClockCheck aria-hidden className="size-3.5" />
						{formatClock(new Date(item.completedAt).getTime())}
					</span>
					{item.scheduledDate && (
						<span className="inline-flex items-center gap-1">
							<IconCalendarEvent aria-hidden className="size-3.5" />
							{formatDay(item.scheduledDate, today)}
						</span>
					)}
					{task.recurrence && (
						<span className="inline-flex items-center gap-1">
							<IconRepeat aria-hidden className="size-3.5" />
							{formatRecurrence(task.recurrence)}
						</span>
					)}
					{project && <ProjectName project={project} projects={projects} />}
				</span>
			</button>
		</div>
	);
}
