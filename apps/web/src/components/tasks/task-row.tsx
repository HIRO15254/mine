import {
	IconCalendarEvent,
	IconCheck,
	IconClockPlay,
	IconFlag,
	IconHourglass,
	IconPlayerPlay,
	IconRepeat,
	IconSparkles,
} from "@tabler/icons-react";
import type { CSSProperties } from "react";

import { IconButton } from "@/components/ui/icon-button/icon-button";

import {
	dueTone,
	formatDay,
	formatRecurrence,
	PRIORITY_RING,
	type Project,
	type Task,
} from "@/lib/tasks";

/** The label that marks a next action; it carries the light. */
const NEXT_LABEL = "next";

import { cn } from "@/lib/utils";

import { ProjectName } from "./project-name";

/** A short buzz on phones that have one, so the check is felt as well as seen. */
function tap() {
	if ("vibrate" in navigator) {
		navigator.vibrate(12);
	}
}

const TONE_CLASS = {
	overdue: "text-destructive-text",
	today: "text-success-text",
	soon: "text-warning-text",
	later: "text-muted-foreground",
} as const;

/**
 * The 最速実行可能日 when it is still ahead: such a task stays listed, but
 * quieter, with the day it opens.
 */
function startsLater(task: Task, today: string): string | null {
	return task.startDate !== null && task.startDate > today
		? task.startDate
		: null;
}

export function TaskRow({
	isCompleting = false,
	isSaving = false,
	onComplete,
	onOpen,
	onStartTimer,
	projects,
	showProject = true,
	task,
	today,
}: {
	isCompleting?: boolean;
	/** Just added and not saved yet: shown, but not usable until it is. */
	isSaving?: boolean;
	onComplete: (task: Task) => void;
	onOpen: (task: Task) => void;
	/** Starts the timer on this task; the button is hidden without it. */
	onStartTimer?: (task: Task) => void;
	projects: Project[];
	showProject?: boolean;
	task: Task;
	today: string;
}) {
	const project = projects.find((p) => p.id === task.projectId);
	const startsOn = startsLater(task, today);
	const hasMeta =
		startsOn ||
		task.scheduledDate ||
		task.deadline ||
		task.recurrence ||
		task.labels.length > 0 ||
		(showProject && project) ||
		task.estimateMinutes;
	return (
		<div
			aria-busy={isSaving || undefined}
			className={cn(
				"group/task flex min-h-[var(--m-list-row)] items-start gap-2.5 rounded-md px-2 desk:py-2.5 py-3",
				isSaving && "pointer-events-none opacity-60",
				isCompleting && "task-done"
			)}
		>
			<button
				aria-label={`「${task.title}」を完了にする`}
				className={cn(
					"mt-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border-[1.5px] bg-transparent p-0 outline-none transition-[background-color,transform] duration-200 ease-[var(--ease-spring)] hover:scale-110 hover:bg-accent focus-visible:shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--ring)]",
					PRIORITY_RING[task.priority],
					isCompleting && "check-done"
				)}
				disabled={isCompleting || isSaving}
				onClick={() => {
					tap();
					onComplete(task);
				}}
				style={
					project
						? ({ "--c": `var(--${project.color})` } as CSSProperties)
						: undefined
				}
				type="button"
			>
				<IconCheck
					aria-hidden
					className={cn(
						"size-3 opacity-0 transition-opacity group-hover/task:opacity-60",
						isCompleting && "size-3.5 opacity-100"
					)}
					stroke={isCompleting ? 3 : 2}
				/>
			</button>
			<button
				className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1.5 border-0 bg-transparent p-0 text-left text-foreground outline-none focus-visible:shadow-[0_0_0_2px_var(--ring)]"
				onClick={() => onOpen(task)}
				type="button"
			>
				<span
					className={cn(
						"desk:text-sm text-[length:var(--m-text-body)] leading-5",
						startsOn && "text-muted-foreground",
						isCompleting && "text-muted-foreground line-through"
					)}
				>
					{task.title}
				</span>
				{hasMeta && (
					<span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-muted-foreground text-xs">
						{startsOn && (
							<span className="inline-flex items-center gap-1">
								<IconClockPlay aria-hidden className="size-3.5" />
								{formatDay(startsOn, today)}から
							</span>
						)}
						{task.scheduledDate && (
							<span
								className={cn(
									"inline-flex items-center gap-1",
									TONE_CLASS[dueTone(task.scheduledDate, today)]
								)}
							>
								<IconCalendarEvent aria-hidden className="size-3.5" />
								{formatDay(task.scheduledDate, today)}
							</span>
						)}
						{task.deadline && (
							<span
								className={cn(
									"inline-flex items-center gap-1",
									TONE_CLASS[dueTone(task.deadline, today)]
								)}
							>
								<IconFlag aria-hidden className="size-3.5" />
								{formatDay(task.deadline, today)}まで
							</span>
						)}
						{task.recurrence && (
							<span className="inline-flex items-center gap-1">
								<IconRepeat aria-hidden className="size-3.5" />
								{formatRecurrence(task.recurrence)}
							</span>
						)}
						{task.estimateMinutes && (
							<span className="inline-flex items-center gap-1">
								<IconHourglass aria-hidden className="size-3.5" />
								{task.estimateMinutes}分
							</span>
						)}
						{task.labels.map((label) =>
							label.name === NEXT_LABEL ? (
								<span
									className="inline-flex items-center gap-1 text-primary-text"
									key={label.id}
								>
									<IconSparkles aria-hidden className="size-3.5" />
									{label.name}
								</span>
							) : (
								<span key={label.id}>{label.name}</span>
							)
						)}
						{showProject && project && (
							<ProjectName project={project} projects={projects} />
						)}
					</span>
				)}
			</button>
			{onStartTimer && (
				<IconButton
					className="-my-1 shrink-0 desk:opacity-0 desk:focus-visible:opacity-100 desk:group-hover/task:opacity-100"
					label={`「${task.title}」を計測`}
					onClick={() => onStartTimer(task)}
				>
					<IconPlayerPlay aria-hidden />
				</IconButton>
			)}
		</div>
	);
}
