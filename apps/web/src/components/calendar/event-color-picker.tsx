import {
	EVENT_COLOR_ORDER,
	EVENT_COLORS,
	type EventColorId,
} from "@mine/api/google/colors";
import { IconCheck } from "@tabler/icons-react";
import type { CSSProperties } from "react";

import { cn } from "@/lib/utils";

/**
 * Google Calendar's eleven event colors and the calendar's own, as round
 * swatches. The colors are Google's, so they are data, not theme tokens.
 */
export function EventColorPicker({
	calendarColor,
	label,
	onChange,
	value,
}: {
	/** What the event shows with no color of its own. */
	calendarColor: string;
	label: string;
	onChange: (value: EventColorId | null) => void;
	value: EventColorId | null;
}) {
	const swatches: Array<{
		color: string;
		id: EventColorId | null;
		name: string;
	}> = [
		{ color: calendarColor, id: null, name: "カレンダーの色" },
		...EVENT_COLOR_ORDER.map((id) => ({
			color: EVENT_COLORS[id].hex,
			id,
			name: EVENT_COLORS[id].name,
		})),
	];
	return (
		<fieldset className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0">
			<legend className="sr-only">{label}</legend>
			{swatches.map((swatch) => {
				const checked = swatch.id === value;
				return (
					<button
						aria-label={swatch.name}
						aria-pressed={checked}
						className={cn(
							"press flex size-6 cursor-pointer items-center justify-center rounded-full border-0 bg-[var(--c)] p-0 text-white outline-none focus-visible:shadow-[0_0_0_2px_var(--ring)]",
							swatch.id === null &&
								"shadow-[inset_0_0_0_2px_var(--background)] ring-1 ring-[var(--c)]",
							checked &&
								"shadow-[0_0_0_2px_var(--background),0_0_0_4px_var(--c)]"
						)}
						key={swatch.id ?? "calendar"}
						onClick={() => onChange(swatch.id)}
						style={{ "--c": swatch.color } as CSSProperties}
						title={swatch.name}
						type="button"
					>
						{checked ? <IconCheck aria-hidden className="size-3.5" /> : null}
					</button>
				);
			})}
		</fieldset>
	);
}
