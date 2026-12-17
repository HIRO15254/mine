import { account } from "@mine/db/schema/auth";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../context";
import {
	createGoogleHealthClient,
	GOOGLE_HEALTH_SCOPES,
	GoogleHealthAuthError,
	type GoogleHealthClient,
	GoogleHealthDisabledError,
	GoogleHealthRequestError,
} from "../google/health";
import {
	MAX_HEALTH_DAYS,
	MAX_HEART_RATE_SPAN,
	readHealthDays,
	readHeartRate,
} from "../health/summary";
import { protectedProcedure, router } from "../index";
import { diffDays } from "../tasks/dates";
import { dayKey } from "../tasks/schema";

/** better-auth stores granted scopes joined by commas (Google: spaces). */
const SCOPE_SEPARATOR = /[\s,]+/;

/** Shown to the web client so it can offer to link Google Health. */
export const HEALTH_NOT_CONNECTED = "GOOGLE_HEALTH_NOT_CONNECTED";
/** The server's Google Cloud project has not enabled the Google Health API. */
export const HEALTH_API_DISABLED = "GOOGLE_HEALTH_API_DISABLED";

function notConnected(): TRPCError {
	return new TRPCError({
		code: "PRECONDITION_FAILED",
		message: HEALTH_NOT_CONNECTED,
	});
}

async function withHealth<T>(
	ctx: Pick<Context, "fetch" | "getGoogleAccessToken">,
	run: (client: GoogleHealthClient) => Promise<T>
): Promise<T> {
	const token = await ctx.getGoogleAccessToken();
	if (!token) {
		throw notConnected();
	}
	try {
		return await run(createGoogleHealthClient(token, ctx.fetch));
	} catch (error) {
		if (error instanceof GoogleHealthAuthError) {
			throw notConnected();
		}
		if (error instanceof GoogleHealthDisabledError) {
			throw new TRPCError({
				code: "PRECONDITION_FAILED",
				message: HEALTH_API_DISABLED,
			});
		}
		if (error instanceof GoogleHealthRequestError) {
			throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
		}
		throw new TRPCError({
			code: "BAD_GATEWAY",
			message: "Google Health could not be reached",
		});
	}
}

const daysInput = z
	.object({ from: dayKey, to: dayKey })
	.refine(
		(range) =>
			range.to >= range.from &&
			diffDays(range.from, range.to) < MAX_HEALTH_DAYS,
		{
			message: `to must not be before from, and within ${MAX_HEALTH_DAYS} days`,
		}
	);

const heartRateInput = z
	.object({ from: z.number().int(), to: z.number().int() })
	.refine(
		(range) =>
			range.to > range.from && range.to - range.from <= MAX_HEART_RATE_SPAN,
		{ message: "to must be after from and within 24 hours" }
	);

/**
 * The user's Fitbit data, read live from Google Health with the Google
 * account they sign in with. Nothing is stored in Mine; Google keeps it.
 */
export const healthRouter = router({
	/** Whether the Google sign-in carries every Google Health scope. */
	connection: protectedProcedure.query(async ({ ctx }) => {
		const rows = await ctx.db
			.select({ scope: account.scope })
			.from(account)
			.where(
				and(
					eq(account.userId, ctx.session.user.id),
					eq(account.providerId, "google")
				)
			);
		const granted = new Set(
			rows.flatMap((row) =>
				(row.scope ?? "").split(SCOPE_SEPARATOR).filter(Boolean)
			)
		);
		const missing = GOOGLE_HEALTH_SCOPES.filter((scope) => !granted.has(scope));
		return {
			connected: missing.length === 0,
			missing,
			scopes: GOOGLE_HEALTH_SCOPES,
		};
	}),

	/** Each day's activity, heart and sleep, `from` through `to` inclusive. */
	days: protectedProcedure
		.input(daysInput)
		.query(({ ctx, input }) =>
			withHealth(ctx, (client) => readHealthDays(client, input.from, input.to))
		),

	/** Heart-rate samples between two instants (24 hours at most). */
	heartRate: protectedProcedure
		.input(heartRateInput)
		.query(({ ctx, input }) =>
			withHealth(ctx, (client) => readHeartRate(client, input.from, input.to))
		),
});
