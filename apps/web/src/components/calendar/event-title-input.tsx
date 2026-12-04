import type { RouterOutputs } from "@mine/api/routers/index";
import { IconHash, IconHistory } from "@tabler/icons-react";
import {
	type KeyboardEvent,
	type SyntheticEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import { MarkedInput, type TextMark } from "@/components/tasks/marked-input";
import { ProjectName } from "@/components/tasks/project-name";
import { useControlSize } from "@/hooks/use-media-query";
import { moveActive, replaceToken, tokenAtCaret } from "@/lib/caret-token";
import type { EventToken } from "@/lib/event-entry";
import { suggestQuickAdd } from "@/lib/quick-add";
import type { Project } from "@/lib/tasks";
import { cn } from "@/lib/utils";

export type RecentEvent = RouterOutputs["calendar"]["recentEvents"][number];

const MAX_RECENT = 6;
const SPACES = /\s+/g;
const lower = (value: string) => value.toLocaleLowerCase("ja");

/**
 * Titles entered before that contain what is typed (those that start with it
 * first, then the most used), leaving out the one already typed in full.
 */
export function matchingRecent(
	recent: RecentEvent[],
	typed: string
): RecentEvent[] {
	const wanted = lower(typed.trim());
	if (!wanted) {
		return [];
	}
	const starts = (item: RecentEvent) => lower(item.title).startsWith(wanted);
	return recent
		.filter(
			(item) =>
				lower(item.title).includes(wanted) && lower(item.title) !== wanted
		)
		.sort((a, b) => Number(!starts(a)) - Number(!starts(b)))
		.slice(0, MAX_RECENT);
}

function tokenMark(token: EventToken, projects: Project[]): TextMark {
	if (token.kind !== "project") {
		return { ...token, color: "var(--success)" };
	}
	const project = projects.find((item) => item.id === token.projectId);
	return { ...token, color: project ? `var(--${project.color})` : null };
}

type Suggestion =
	| { key: string; kind: "project"; project: Project }
	| { key: string; kind: "recent"; recent: RecentEvent };

/**
 * The event's title, which reads the task quick add's shorthand ("#研究",
 * "明日", plus times such as "10:00-11:30"), marked as typed. It offers the
 * projects after "#" and, otherwise, titles entered before.
 */
export function EventTitleInput({
	autoFocus,
	id,
	onChange,
	onPickRecent,
	projects,
	recent,
	tokens,
	value,
}: {
	autoFocus?: boolean;
	id: string;
	onChange: (value: string) => void;
	/** A title entered before was picked: the rest of it fills the event. */
	onPickRecent: (recent: RecentEvent, text: string) => void;
	projects: Project[];
	recent: RecentEvent[];
	/** The shorthand found in the title, to mark. */
	tokens: EventToken[];
	/** What is typed, shorthand and all. */
	value: string;
}) {
	const size = useControlSize();
	const input = useRef<HTMLInputElement>(null);
	const [caret, setCaret] = useState(0);
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(-1);
	const pendingCaret = useRef<number | null>(null);
	useLayoutEffect(() => {
		if (pendingCaret.current !== null) {
			input.current?.setSelectionRange(
				pendingCaret.current,
				pendingCaret.current
			);
			pendingCaret.current = null;
		}
	});

	const token = tokenAtCaret(value, caret, ["#"]);
	const suggestions: Suggestion[] = token
		? suggestQuickAdd({ labels: [], projects, token }).flatMap((item) =>
				item.kind === "project"
					? [{ key: item.key, kind: "project" as const, project: item.project }]
					: []
			)
		: matchingRecent(recent, titleWords(value, tokens)).map((item) => ({
				key: `recent:${item.title}`,
				kind: "recent" as const,
				recent: item,
			}));
	const shown = open && suggestions.length > 0;
	const current = shown ? Math.max(active, 0) : -1;
	const listId = `${id}-suggestions`;

	const change = (text: string, position: number) => {
		onChange(text);
		setCaret(position);
		setActive(-1);
		setOpen(true);
	};

	const pick = (item: Suggestion) => {
		if (item.kind === "project") {
			if (!token) {
				return;
			}
			const next = replaceToken(value, token, `#${item.project.name}`);
			pendingCaret.current = next.caret;
			change(next.text, next.caret);
			return;
		}
		// The title is replaced; the shorthand typed so far stays after it.
		const kept = tokens.map((part) => value.slice(part.start, part.end));
		const text = [item.recent.title, ...kept].join(" ");
		onPickRecent(item.recent, text);
		pendingCaret.current = text.length;
		setCaret(text.length);
		setOpen(false);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229 || !shown) {
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			setActive(moveActive(event.key, current, suggestions.length));
			return;
		}
		if (event.key === "Escape") {
			// Closes the list, not the editor.
			event.preventDefault();
			event.stopPropagation();
			setOpen(false);
			return;
		}
		const item = suggestions[current];
		// Enter saves unless a suggestion was chosen with the arrows; Tab
		// takes the first one.
		const chosen =
			(event.key === "Enter" && active >= 0) ||
			(event.key === "Tab" && !event.shiftKey);
		if (item && chosen) {
			event.preventDefault();
			pick(item);
		}
	};

	const readCaret = (event: SyntheticEvent<HTMLInputElement>) =>
		setCaret(event.currentTarget.selectionStart ?? 0);

	return (
		<div className="relative">
			<MarkedInput
				aria-activedescendant={
					current >= 0 ? `${listId}-${current}` : undefined
				}
				aria-autocomplete="list"
				aria-controls={shown ? listId : undefined}
				aria-expanded={shown}
				autoComplete="off"
				autoFocus={autoFocus}
				id={id}
				marks={tokens.map((item) => tokenMark(item, projects))}
				onBlur={() => setOpen(false)}
				onChange={(event) =>
					change(
						event.target.value,
						event.target.selectionStart ?? event.target.value.length
					)
				}
				onFocus={() => setOpen(true)}
				onKeyDown={onKeyDown}
				onSelect={readCaret}
				placeholder="予定の名前（明日 10:00-11:00 #プロジェクト）"
				ref={input}
				role="combobox"
				size={size}
				value={value}
			/>
			<div
				aria-label="候補"
				className={cn(
					"absolute inset-x-0 top-full z-50 mt-1 flex max-h-64 flex-col gap-px overflow-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-[var(--shadow-popover)]",
					!shown && "hidden"
				)}
				id={listId}
				role="listbox"
			>
				{shown
					? suggestions.map((item, index) => (
							<div
								aria-selected={index === current}
								className={cn(
									"flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
									index === current
										? "bg-primary-soft text-primary-text"
										: "hover:layer-accent"
								)}
								id={`${listId}-${index}`}
								key={item.key}
								// Keep the focus in the box so the caret stays put.
								onMouseDown={(event) => {
									event.preventDefault();
									pick(item);
								}}
								role="option"
								tabIndex={-1}
							>
								{item.kind === "project" ? (
									<>
										<IconHash
											aria-hidden
											className="size-4 shrink-0 text-muted-foreground"
										/>
										<ProjectName
											className="min-w-0 flex-1"
											project={item.project}
											projects={projects}
										/>
									</>
								) : (
									<>
										<IconHistory
											aria-hidden
											className="size-4 shrink-0 text-muted-foreground"
										/>
										<span className="min-w-0 flex-1 truncate">
											{item.recent.title}
										</span>
										{item.recent.location ? (
											<span className="max-w-[45%] shrink-0 truncate text-muted-foreground text-xs">
												{item.recent.location}
											</span>
										) : null}
									</>
								)}
							</div>
						))
					: null}
			</div>
		</div>
	);
}

/** The words of the title that are not shorthand. */
function titleWords(text: string, tokens: EventToken[]): string {
	let rest = "";
	let from = 0;
	for (const token of [...tokens].sort((a, b) => a.start - b.start)) {
		rest += `${text.slice(from, token.start)} `;
		from = token.end;
	}
	return (rest + text.slice(from)).replace(SPACES, " ").trim();
}
