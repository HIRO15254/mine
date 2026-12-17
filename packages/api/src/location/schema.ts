import { z } from "zod";

import { DAY } from "../time/schema";

/** Points older than this are deleted when a new one arrives. */
export const LOCATION_RETENTION_MS = 90 * DAY;
/** The longest span one call may list. */
export const MAX_LOCATION_SPAN = 7 * DAY;
/** The most points one call returns; longer spans are thinned evenly. */
export const MAX_LOCATION_POINTS = 2000;
/** A fix from further ahead than this is a broken clock, not the future. */
export const MAX_CLOCK_SKEW = 5 * 60_000;

/*
 * MacroDroid fills its fields from text, so a number may arrive as "35.68"
 * and a missing reading as "". Both are read here rather than in each app.
 */
const blankToUndefined = (value: unknown) =>
	typeof value === "string" && value.trim() === "" ? undefined : value;

const reading = (schema: z.ZodNumber) =>
	z.preprocess(blankToUndefined, z.coerce.number().pipe(schema));

const optionalReading = (schema: z.ZodNumber) =>
	z.preprocess(blankToUndefined, z.coerce.number().pipe(schema).optional());

/** One fix from the phone, as `/v1/location` and the router take it. */
export const locationFields = {
	accuracy: optionalReading(z.number().min(0).max(100_000)),
	battery: optionalReading(z.number().int().min(0).max(100)),
	latitude: reading(z.number().min(-90).max(90)),
	longitude: reading(z.number().min(-180).max(180)),
	/** Epoch milliseconds of the fix; the time it arrives when left out. */
	recordedAt: optionalReading(z.number().int().positive()),
	speedKmh: optionalReading(z.number().min(0).max(2000)),
};

export const locationInput = z.object(locationFields);
export type LocationInput = z.infer<typeof locationInput>;

/** Keeps at most `limit` items, spread evenly and always with the last one. */
export function thin<T>(items: T[], limit: number): T[] {
	if (items.length <= limit) {
		return items;
	}
	const step = (items.length - 1) / (limit - 1);
	return Array.from(
		{ length: limit },
		(_, index) => items[Math.round(index * step)] as T
	);
}
