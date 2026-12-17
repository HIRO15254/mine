import { locationPoint } from "@mine/db/schema/life";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gte, lt } from "drizzle-orm";
import { z } from "zod";

import { protectedProcedure, router } from "../index";
import {
	LOCATION_RETENTION_MS,
	locationInput,
	MAX_CLOCK_SKEW,
	MAX_LOCATION_POINTS,
	MAX_LOCATION_SPAN,
	thin,
} from "../location/schema";

type Row = typeof locationPoint.$inferSelect;

function toPoint(row: Row) {
	return {
		accuracy: row.accuracy,
		battery: row.battery,
		latitude: row.latitude,
		longitude: row.longitude,
		recordedAt: row.recordedAt,
		speedKmh: row.speedKmh,
	};
}

export type LocationPoint = ReturnType<typeof toPoint>;

const rangeInput = z
	.object({ from: z.number().int(), to: z.number().int() })
	.refine(
		(range) =>
			range.to > range.from && range.to - range.from <= MAX_LOCATION_SPAN,
		{ message: "to must be after from and within 7 days" }
	);

/**
 * Where the phone was. Points come from MacroDroid through `/v1/location`;
 * Claude reads them over MCP. Only the last 90 days are kept.
 */
export const locationRouter = router({
	/** Stores one fix. Sending the same moment twice keeps the first. */
	record: protectedProcedure
		.input(locationInput)
		.mutation(async ({ ctx, input }) => {
			const now = ctx.now();
			const recordedAt = input.recordedAt ?? now;
			if (recordedAt > now + MAX_CLOCK_SKEW) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "recordedAt is in the future",
				});
			}
			const userId = ctx.session.user.id;
			const [inserted] = await ctx.db.batch([
				ctx.db
					.insert(locationPoint)
					.values({
						accuracy: input.accuracy ?? null,
						battery: input.battery ?? null,
						id: crypto.randomUUID(),
						latitude: input.latitude,
						longitude: input.longitude,
						recordedAt,
						speedKmh: input.speedKmh ?? null,
						userId,
					})
					.onConflictDoNothing()
					.returning({ id: locationPoint.id }),
				ctx.db
					.delete(locationPoint)
					.where(
						and(
							eq(locationPoint.userId, userId),
							lt(locationPoint.recordedAt, now - LOCATION_RETENTION_MS)
						)
					),
			]);
			return { recorded: inserted.length > 0, recordedAt };
		}),

	/** The newest point, or null when none has been sent. */
	latest: protectedProcedure.query(async ({ ctx }) => {
		const [row] = await ctx.db
			.select()
			.from(locationPoint)
			.where(eq(locationPoint.userId, ctx.session.user.id))
			.orderBy(desc(locationPoint.recordedAt))
			.limit(1);
		return row ? toPoint(row) : null;
	}),

	/** Points in [from, to), oldest first, thinned to at most 2000. */
	list: protectedProcedure.input(rangeInput).query(async ({ ctx, input }) => {
		const rows = await ctx.db
			.select()
			.from(locationPoint)
			.where(
				and(
					eq(locationPoint.userId, ctx.session.user.id),
					gte(locationPoint.recordedAt, input.from),
					lt(locationPoint.recordedAt, input.to)
				)
			)
			.orderBy(asc(locationPoint.recordedAt));
		return thin(rows, MAX_LOCATION_POINTS).map(toPoint);
	}),
});
