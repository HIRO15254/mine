import {
	type CSSProperties,
	type MouseEvent,
	type PointerEvent,
	type TouchEvent,
	useEffect,
	useRef,
	useState,
} from "react";

import {
	formatTime,
	offsetMinutes,
	resizedSpan,
	selectionSpan,
} from "@/lib/day-grid";
import { cn } from "@/lib/utils";

export interface MinuteSpan {
	end: number;
	start: number;
}

/** How far the pointer moves before a press on the grid becomes a drag. */
const DRAG_PX = 4;
/** A finger held this long on the grid starts selecting time, as on phones. */
const LONG_PRESS_MS = 400;
/** A finger that moves this far before then is scrolling instead. */
const SCROLL_PX = 8;
/** A long press selects an hour until the finger moves. */
const LONG_PRESS_MINUTES = 60;

const spanLabel = (span: MinuteSpan) =>
	`${formatTime(span.start)} – ${formatTime(span.end)}`;

/**
 * The empty grid of one day: a click adds an event at that half hour, a
 * drag (with a mouse) or a long press then drag (with a finger) selects the
 * time the new event takes, as Google Calendar does.
 */
export function CreateLayer({
	hourHeight,
	label,
	onClick,
	onSelect,
}: {
	hourHeight: number;
	label: string;
	onClick: (offset: number) => void;
	onSelect: (span: MinuteSpan) => void;
}) {
	const [selection, setSelection] = useState<MinuteSpan | null>(null);
	const layer = useRef<HTMLButtonElement>(null);
	const press = useRef<{
		active: boolean;
		anchor: number;
		startY: number;
		timer?: ReturnType<typeof setTimeout>;
	} | null>(null);
	// The click that follows a drag must not add a second event.
	const skipClick = useRef(false);

	const offsetOf = (clientY: number) =>
		clientY - (layer.current?.getBoundingClientRect().top ?? 0);

	const finish = () => {
		const current = press.current;
		press.current = null;
		if (current?.timer) {
			clearTimeout(current.timer);
		}
		setSelection((span) => {
			if (current?.active && span) {
				skipClick.current = true;
				// Outside the state update, so the editor opens once.
				queueMicrotask(() => onSelect(span));
			}
			return null;
		});
	};

	// While a finger selects time, the grid must not scroll under it.
	useEffect(() => {
		const node = layer.current;
		if (!node) {
			return;
		}
		const hold = (event: globalThis.TouchEvent) => {
			if (press.current?.active) {
				event.preventDefault();
			}
		};
		node.addEventListener("touchmove", hold, { passive: false });
		return () => node.removeEventListener("touchmove", hold);
	}, []);

	useEffect(
		() => () => {
			if (press.current?.timer) {
				clearTimeout(press.current.timer);
			}
		},
		[]
	);

	const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
		if (event.pointerType !== "mouse" || event.button !== 0) {
			return;
		}
		event.currentTarget.setPointerCapture?.(event.pointerId);
		press.current = {
			active: false,
			anchor: offsetMinutes(offsetOf(event.clientY), hourHeight),
			startY: event.clientY,
		};
	};

	const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
		const current = press.current;
		if (event.pointerType !== "mouse" || !current) {
			return;
		}
		if (!current.active && Math.abs(event.clientY - current.startY) < DRAG_PX) {
			return;
		}
		current.active = true;
		setSelection(
			selectionSpan(
				current.anchor,
				offsetMinutes(offsetOf(event.clientY), hourHeight)
			)
		);
	};

	const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
		if (event.pointerType === "mouse") {
			finish();
		}
	};

	const onTouchStart = (event: TouchEvent<HTMLButtonElement>) => {
		const touch = event.touches[0];
		if (!touch || event.touches.length > 1) {
			finish();
			return;
		}
		const anchor = offsetMinutes(offsetOf(touch.clientY), hourHeight);
		const startY = touch.clientY;
		press.current = {
			active: false,
			anchor,
			startY,
			timer: setTimeout(() => {
				if (!press.current) {
					return;
				}
				press.current.active = true;
				press.current.startY = startY;
				navigator.vibrate?.(10);
				setSelection(selectionSpan(anchor, anchor + LONG_PRESS_MINUTES - 1));
			}, LONG_PRESS_MS),
		};
	};

	const onTouchMove = (event: TouchEvent<HTMLButtonElement>) => {
		const current = press.current;
		const touch = event.touches[0];
		if (!(current && touch)) {
			return;
		}
		const moved = Math.abs(touch.clientY - current.startY);
		if (!current.active) {
			if (moved > SCROLL_PX) {
				finish();
			}
			return;
		}
		if (moved >= DRAG_PX) {
			setSelection(
				selectionSpan(
					current.anchor,
					offsetMinutes(offsetOf(touch.clientY), hourHeight)
				)
			);
		}
	};

	const onTouchEnd = (event: TouchEvent<HTMLButtonElement>) => {
		if (press.current?.active) {
			// No click after a long press: the selection opens the editor.
			event.preventDefault();
		}
		finish();
	};

	const onLayerClick = (event: MouseEvent<HTMLButtonElement>) => {
		if (skipClick.current) {
			skipClick.current = false;
			return;
		}
		onClick(offsetOf(event.clientY));
	};

	return (
		<>
			<button
				aria-label={label}
				className="absolute inset-0 cursor-cell select-none border-0 bg-transparent p-0 outline-none [-webkit-touch-callout:none]"
				data-slot="add-event"
				onClick={onLayerClick}
				onContextMenu={(event) => {
					if (press.current) {
						event.preventDefault();
					}
				}}
				onPointerCancel={finish}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onTouchCancel={finish}
				onTouchEnd={onTouchEnd}
				onTouchMove={onTouchMove}
				onTouchStart={onTouchStart}
				ref={layer}
				tabIndex={-1}
				type="button"
			/>
			{selection ? (
				<div
					aria-hidden
					className="pointer-events-none absolute inset-x-0.5 z-[21] flex items-start overflow-hidden rounded-md bg-primary px-1.5 py-0.5 text-[11px] text-primary-foreground tabular-nums shadow-[var(--shadow-lg)]"
					data-slot="new-event-selection"
					style={{
						height: Math.max(
							((selection.end - selection.start) / 60) * hourHeight - 2,
							12
						),
						top: (selection.start / 60) * hourHeight + 1,
					}}
				>
					<span className="font-medium">（タイトルなし）</span>
					<span className="ml-1.5 font-mono">{spanLabel(selection)}</span>
				</div>
			) : null}
		</>
	);
}

/**
 * Dragging a block's top or bottom edge to change when it starts or ends:
 * `preview` is the span to draw meanwhile, and `commit` runs on release.
 */
export function useEdgeResize({
	hourHeight,
	onCommit,
	span,
}: {
	hourHeight: number;
	onCommit: (edge: "end" | "start", span: MinuteSpan) => void;
	span: MinuteSpan;
}) {
	const [preview, setPreview] = useState<MinuteSpan | null>(null);
	const drag = useRef<{
		edge: "end" | "start";
		latest: MinuteSpan;
		startY: number;
	} | null>(null);

	const handle = (edge: "end" | "start") => ({
		"data-edge": edge,
		// The block's own drag (dnd-kit) must not start from an edge.
		onClick: (event: MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
		},
		onMouseDown: (event: MouseEvent) => event.stopPropagation(),
		onPointerCancel: () => {
			drag.current = null;
			setPreview(null);
		},
		onPointerDown: (event: PointerEvent<HTMLElement>) => {
			if (event.pointerType === "mouse" && event.button !== 0) {
				return;
			}
			event.stopPropagation();
			event.preventDefault();
			event.currentTarget.setPointerCapture?.(event.pointerId);
			drag.current = { edge, latest: span, startY: event.clientY };
		},
		onPointerMove: (event: PointerEvent<HTMLElement>) => {
			const current = drag.current;
			if (!current) {
				return;
			}
			const delta = ((event.clientY - current.startY) / hourHeight) * 60;
			const next = resizedSpan(span, edge, span[edge] + delta);
			current.latest = next;
			setPreview((shown) =>
				shown?.start === next.start && shown.end === next.end ? shown : next
			);
		},
		onPointerUp: (event: PointerEvent<HTMLElement>) => {
			const current = drag.current;
			drag.current = null;
			setPreview(null);
			event.stopPropagation();
			if (
				current &&
				(current.latest.start !== span.start || current.latest.end !== span.end)
			) {
				onCommit(edge, current.latest);
			}
		},
		onTouchStart: (event: TouchEvent) => event.stopPropagation(),
	});

	return { handle, preview };
}

/** The strip along a block's top or bottom edge that resizes it. */
export function EdgeHandle({
	edge,
	label,
	props,
}: {
	edge: "end" | "start";
	label: string;
	props: ReturnType<ReturnType<typeof useEdgeResize>["handle"]>;
}) {
	return (
		<span
			{...props}
			aria-hidden
			className={cn(
				"group/edge absolute inset-x-0 z-[2] flex h-1.5 cursor-ns-resize touch-none justify-center",
				edge === "start" ? "top-0" : "bottom-0"
			)}
			data-slot="resize-handle"
			title={label}
		>
			<span className="mt-0.5 h-0.5 w-4 rounded-full bg-foreground/40 opacity-0 transition-opacity group-hover/edge:opacity-100" />
		</span>
	);
}

/** A block's style with a resize preview laid over its place. */
export function previewStyle(
	style: CSSProperties,
	preview: MinuteSpan | null,
	hourHeight: number
): CSSProperties {
	if (!preview) {
		return style;
	}
	return {
		...style,
		height: Math.max(((preview.end - preview.start) / 60) * hourHeight - 2, 12),
		top: (preview.start / 60) * hourHeight + 1,
		zIndex: 30,
	};
}

export { spanLabel };
