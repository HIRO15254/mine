import { calendarPreference } from "@mine/db/schema/calendar";
import { TRPCError } from "@trpc/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../context";
import {
	type CalendarEvent,
	createGoogleCalendarClient,
	GoogleCalendarAuthError,
	type GoogleCalendarClient,
	GoogleCalendarForbiddenError,
	GoogleCalendarNotFoundError,
} from "../google/calendar";
import { suggestPlaces } from "../google/places";
import {
	calendarId,
	eventColorId,
	eventDescription,
	eventId,
	eventLocation,
	eventRepeat,
	eventTiming,
	eventTitle,
	repeatRule,
} from "../google/schema";
import { protectedProcedure, router } from "../index";
import { assertProject } from "../projects/owned";
import { MAX_LIST_SPAN } from "../time/schema";

const DAY_MS = 86_400_000;
/** How far back and ahead the title suggestions look. */
const RECENT_BACK_MS = 183 * DAY_MS;
const RECENT_AHEAD_MS = 62 * DAY_MS;
/** The most titles suggested from. */
const MAX_RECENT = 300;

/** Past events folded to one entry per title; see `calendar.recentEvents`. */
export function recentEntries(events: CalendarEvent[]) {
	const byTitle = new Map<
		string,
		{ count: number; event: CalendarEvent; lastStart: number }
	>();
	for (const event of events) {
		const title = event.title.trim();
		if (!title) {
			continue;
		}
		const key = title.toLocaleLowerCase("ja");
		const start = Date.parse(event.start);
		const seen = byTitle.get(key);
		if (!seen) {
			byTitle.set(key, { count: 1, event, lastStart: start });
			continue;
		}
		seen.count += 1;
		if (start > seen.lastStart) {
			seen.event = event;
			seen.lastStart = start;
		}
	}
	return [...byTitle.values()]
		.sort((a, b) => b.count - a.count || b.lastStart - a.lastStart)
		.slice(0, MAX_RECENT)
		.map(({ count, event }) => ({
			allDay: event.allDay,
			colorId: event.colorId,
			count,
			location: event.location,
			/** Minutes a timed event lasted; null for all-day ones. */
			minutes: event.allDay
				? null
				: Math.round(
						(Date.parse(event.end) - Date.parse(event.start)) / 60_000
					),
			projectId: event.projectId,
			title: event.title.trim(),
		}));
}

/** Shown to the web client so it can offer to reconnect Google. */
export const CALENDAR_NOT_CONNECTED = "GOOGLE_CALENDAR_NOT_CONNECTED";

const rangeInput = z
	.object({
		timeMax: z.iso.datetime({ offset: true }),
		timeMin: z.iso.datetime({ offset: true }),
	})
	.refine(
		(range) => {
			const span = Date.parse(range.timeMax) - Date.parse(range.timeMin);
			return span > 0 && span <= MAX_LIST_SPAN;
		},
		{ message: "timeMax must be after timeMin and within 62 days" }
	);

function notConnected(): TRPCError {
	return new TRPCError({
		code: "PRECONDITION_FAILED",
		message: CALENDAR_NOT_CONNECTED,
	});
}

async function withGoogle<T>(
	ctx: Pick<Context, "fetch" | "getGoogleAccessToken">,
	run: (client: GoogleCalendarClient) => Promise<T>
): Promise<T> {
	const token = await ctx.getGoogleAccessToken();
	if (!token) {
		throw notConnected();
	}
	try {
		return await run(createGoogleCalendarClient(token, ctx.fetch));
	} catch (error) {
		if (error instanceof GoogleCalendarAuthError) {
			throw notConnected();
		}
		if (error instanceof GoogleCalendarForbiddenError) {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "This calendar or event cannot be changed",
			});
		}
		if (error instanceof GoogleCalendarNotFoundError) {
			throw new TRPCError({ code: "NOT_FOUND", message: "Event not found" });
		}
		throw error;
	}
}

async function calendarsWithVisibility(
	ctx: Pick<Context, "db">,
	userId: string,
	client: GoogleCalendarClient
) {
	const [calendars, preferences] = await Promise.all([
		client.listCalendars(),
		ctx.db
			.select({
				calendarId: calendarPreference.calendarId,
				visible: calendarPreference.visible,
			})
			.from(calendarPreference)
			.where(eq(calendarPreference.userId, userId)),
	]);
	const visibility = new Map(
		preferences.map((row) => [row.calendarId, row.visible])
	);
	return calendars
		.map((calendar) => ({
			color: calendar.color,
			id: calendar.id,
			name: calendar.name,
			primary: calendar.primary,
			visible: visibility.get(calendar.id) ?? calendar.selected,
			writable: calendar.writable,
		}))
		.sort((a, b) => Number(b.primary) - Number(a.primary));
}

export const calendarRouter = router({
	calendars: protectedProcedure.query(({ ctx }) =>
		withGoogle(ctx, (client) =>
			calendarsWithVisibility(ctx, ctx.session.user.id, client)
		)
	),

	setVisibility: protectedProcedure
		.input(z.object({ calendarId: z.string().min(1), visible: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			await ctx.db
				.insert(calendarPreference)
				.values({
					calendarId: input.calendarId,
					userId: ctx.session.user.id,
					visible: input.visible,
				})
				.onConflictDoUpdate({
					target: [calendarPreference.userId, calendarPreference.calendarId],
					set: { updatedAt: sql`(unixepoch())`, visible: input.visible },
				});
			return input;
		}),

	events: protectedProcedure.input(rangeInput).query(({ ctx, input }) =>
		withGoogle(ctx, async (client) => {
			const calendars = (
				await calendarsWithVisibility(ctx, ctx.session.user.id, client)
			).filter((calendar) => calendar.visible);
			const perCalendar = await Promise.all(
				calendars.map(async (calendar) =>
					(await client.listEvents(calendar.id, input)).map(
						(event): CalendarEvent & { color: string } => ({
							...event,
							color: event.color ?? calendar.color,
						})
					)
				)
			);
			return {
				calendars: calendars.map(({ color, id, name, writable }) => ({
					color,
					id,
					name,
					writable,
				})),
				events: perCalendar.flat(),
			};
		})
	),

	/**
	 * Adds an event to one of the user's writable calendars. A project is
	 * kept on the event in Google, so Mine stores nothing of it.
	 */
	createEvent: protectedProcedure
		.input(
			z.object({
				calendarId,
				colorId: eventColorId.nullish(),
				description: eventDescription.nullish(),
				location: eventLocation.nullish(),
				projectId: z.string().min(1).nullish(),
				repeat: eventRepeat.nullish(),
				title: eventTitle,
				when: eventTiming,
			})
		)
		.mutation(async ({ ctx, input }) => {
			if (input.projectId) {
				await assertProject(ctx, ctx.session.user.id, input.projectId);
			}
			return withGoogle(ctx, (client) =>
				client.insertEvent(input.calendarId, {
					description: input.description ?? null,
					location: input.location ?? null,
					title: input.title,
					when: input.when,
					...(input.colorId ? { colorId: input.colorId } : {}),
					...(input.projectId ? { projectId: input.projectId } : {}),
					...(input.repeat ? { recurrence: repeatRule(input.repeat) } : {}),
				})
			);
		}),

	/**
	 * Changes an event. Fields left out stay as they are; one occurrence of a
	 * repeating event changes only that occurrence.
	 */
	updateEvent: protectedProcedure
		.input(
			z.object({
				calendarId,
				colorId: eventColorId.nullish(),
				description: eventDescription.nullish(),
				eventId,
				location: eventLocation.nullish(),
				projectId: z.string().min(1).nullish(),
				title: eventTitle.optional(),
				when: eventTiming.optional(),
			})
		)
		.mutation(async ({ ctx, input }) => {
			if (input.projectId) {
				await assertProject(ctx, ctx.session.user.id, input.projectId);
			}
			const { calendarId: calendar, eventId: event, ...changes } = input;
			return withGoogle(ctx, (client) =>
				client.patchEvent(calendar, event, changes)
			);
		}),

	/**
	 * What the user has entered before, for the title's suggestions: each
	 * title once (most used first), with the location, color, project and
	 * length it last had. Read from the writable calendars over the last
	 * half year and the coming two months.
	 */
	recentEvents: protectedProcedure.query(({ ctx }) =>
		withGoogle(ctx, async (client) => {
			const now = ctx.now();
			const range = {
				timeMax: new Date(now + RECENT_AHEAD_MS).toISOString(),
				timeMin: new Date(now - RECENT_BACK_MS).toISOString(),
			};
			const calendars = (
				await calendarsWithVisibility(ctx, ctx.session.user.id, client)
			).filter((calendar) => calendar.writable);
			const events = (
				await Promise.all(
					calendars.map((calendar) => client.listEvents(calendar.id, range))
				)
			).flat();
			return recentEntries(events);
		})
	),

	/**
	 * Places matching what is typed in an event's location, from Google Maps.
	 * `available` is false when the server has no Maps key, so the editor
	 * keeps a plain text field.
	 */
	places: protectedProcedure
		.input(
			z.object({
				query: z.string().trim().max(200),
				sessionToken: z.string().min(1).max(64).optional(),
			})
		)
		.query(async ({ ctx, input }) => {
			if (!ctx.mapsApiKey) {
				return { available: false, places: [] };
			}
			if (input.query.length < 2) {
				return { available: true, places: [] };
			}
			try {
				return {
					available: true,
					places: await suggestPlaces(ctx.fetch, ctx.mapsApiKey, input),
				};
			} catch (error) {
				throw new TRPCError({
					cause: error,
					code: "BAD_GATEWAY",
					message: "Place suggestions are unavailable",
				});
			}
		}),

	deleteEvent: protectedProcedure
		.input(z.object({ calendarId, eventId }))
		.mutation(({ ctx, input }) =>
			withGoogle(ctx, async (client) => {
				await client.deleteEvent(input.calendarId, input.eventId);
				return { calendarId: input.calendarId, eventId: input.eventId };
			})
		),
});
