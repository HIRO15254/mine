import { IconMapPin } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useId, useState } from "react";

import { Input } from "@/components/ui/input/input";
import { useControlSize } from "@/hooks/use-media-query";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";

/** How long typing pauses before Google Maps is asked. */
const DEBOUNCE_MS = 250;

/** Google Maps searching for a place, as Google Calendar links a location. */
export function mapsUrl(location: string): string {
	return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}

function useDebounced<T>(value: T, ms: number): T {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), ms);
		return () => clearTimeout(timer);
	}, [value, ms]);
	return settled;
}

/**
 * The location field: free text, with places from Google Maps offered while
 * typing when the server has a Maps key, and a link to the map.
 */
export function PlaceInput({
	id,
	onChange,
	value,
}: {
	id: string;
	onChange: (value: string) => void;
	value: string;
}) {
	const size = useControlSize();
	const listId = useId();
	// One typing session, for Google's billing of suggestions.
	const [sessionToken] = useState(() => crypto.randomUUID());
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(-1);
	const query = useDebounced(value.trim(), DEBOUNCE_MS);
	const support = useQuery({
		...trpc.calendar.places.queryOptions({ query: "" }),
		retry: false,
		staleTime: Number.POSITIVE_INFINITY,
	});
	const available = support.data?.available === true;
	const places = useQuery({
		...trpc.calendar.places.queryOptions({ query, sessionToken }),
		enabled: available && open && query.length >= 2,
		retry: false,
		staleTime: 5 * 60_000,
	});
	const options = open && query.length >= 2 ? (places.data?.places ?? []) : [];
	const shown = options.length > 0;

	const pick = (text: string) => {
		onChange(text);
		setOpen(false);
		setActive(-1);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (!shown) {
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const step = event.key === "ArrowDown" ? 1 : -1;
			setActive((index) => (index + step + options.length) % options.length);
		} else if (event.key === "Enter" && active >= 0) {
			event.preventDefault();
			const option = options[active];
			if (option) {
				pick(option.text);
			}
		} else if (event.key === "Escape") {
			event.stopPropagation();
			setOpen(false);
		}
	};

	return (
		<div className="relative flex flex-col gap-1">
			<Input
				aria-activedescendant={
					shown && active >= 0 ? `${listId}-${active}` : undefined
				}
				aria-autocomplete="list"
				aria-controls={shown ? listId : undefined}
				aria-expanded={shown}
				autoComplete="off"
				id={id}
				onBlur={() => setOpen(false)}
				onChange={(change) => {
					onChange(change.target.value);
					setOpen(true);
					setActive(-1);
				}}
				onKeyDown={onKeyDown}
				placeholder={available ? "場所を検索" : undefined}
				role="combobox"
				size={size}
				value={value}
			/>
			{shown ? (
				<div
					className="absolute top-full right-0 left-0 z-50 mt-1 flex flex-col overflow-hidden rounded-md border border-border bg-popover py-1 shadow-[var(--shadow-lg)]"
					id={listId}
					role="listbox"
				>
					{options.map((option, index) => (
						<div
							aria-selected={index === active}
							className={cn(
								"flex cursor-pointer items-start gap-2 px-2.5 py-1.5 text-sm",
								index === active ? "layer-accent" : "hover:layer-accent"
							)}
							id={`${listId}-${index}`}
							key={option.id}
							// Before the input's blur closes the list.
							onMouseDown={(event) => {
								event.preventDefault();
								pick(option.text);
							}}
							role="option"
							tabIndex={-1}
						>
							<IconMapPin
								aria-hidden
								className="mt-0.5 size-4 shrink-0 text-muted-foreground"
							/>
							<span className="flex min-w-0 flex-col">
								<span className="truncate">{option.name}</span>
								{option.address ? (
									<span className="truncate text-muted-foreground text-xs">
										{option.address}
									</span>
								) : null}
							</span>
						</div>
					))}
				</div>
			) : null}
			{value.trim() ? (
				<a
					className="inline-flex items-center gap-1 self-start text-primary-text text-xs no-underline hover:underline"
					href={mapsUrl(value.trim())}
					rel="noopener"
					target="_blank"
				>
					<IconMapPin aria-hidden className="size-3.5" />
					地図で開く
				</a>
			) : null}
		</div>
	);
}
