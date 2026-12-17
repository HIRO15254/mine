import { homeEvent, switchbotLink } from "@mine/db/schema/life";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../context";
import {
	MAX_HOME_EVENT_SPAN,
	MAX_HOME_EVENTS,
	SWITCHBOT_HOOK_PREFIX,
	writeHomeEvent,
} from "../home/events";
import {
	SwitchBotAuthError,
	SwitchBotClient,
	SwitchBotRequestError,
} from "../home/switchbot";
import { browserProcedure, protectedProcedure, router } from "../index";
import { generateToken, hashToken } from "../tokens";

/** Shown so the client can offer to link SwitchBot in settings. */
export const SWITCHBOT_NOT_CONNECTED = "SWITCHBOT_NOT_CONNECTED";
/** The stored token or secret stopped working; it must be entered again. */
export const SWITCHBOT_AUTH_FAILED = "SWITCHBOT_AUTH_FAILED";

const id = z.string().trim().min(1).max(100);

const commandInput = z.object({
	command: z.string().trim().min(1).max(100),
	commandType: z.enum(["command", "customize"]).optional(),
	deviceId: id,
	parameter: z
		.union([z.string().max(200), z.number(), z.record(z.string(), z.unknown())])
		.optional(),
});

const rangeInput = z
	.object({
		deviceId: id.optional(),
		from: z.number().int(),
		to: z.number().int(),
	})
	.refine(
		(range) =>
			range.to > range.from && range.to - range.from <= MAX_HOME_EVENT_SPAN,
		{ message: "to must be after from and within 31 days" }
	);

type Ctx = Pick<Context, "db" | "fetch" | "now"> & {
	session: { user: { id: string } };
};

async function clientFor(ctx: Ctx): Promise<SwitchBotClient> {
	const [link] = await ctx.db
		.select({ secret: switchbotLink.secret, token: switchbotLink.token })
		.from(switchbotLink)
		.where(eq(switchbotLink.userId, ctx.session.user.id))
		.limit(1);
	if (!link) {
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message: SWITCHBOT_NOT_CONNECTED,
		});
	}
	return new SwitchBotClient(link, ctx.fetch, ctx.now);
}

/** Turns SwitchBot's refusals into errors that say what to do. */
async function withSwitchBot<T>(
	ctx: Ctx,
	run: (client: SwitchBotClient) => Promise<T>
): Promise<T> {
	const client = await clientFor(ctx);
	try {
		return await run(client);
	} catch (error) {
		if (error instanceof SwitchBotAuthError) {
			throw new TRPCError({
				cause: error,
				code: "PRECONDITION_FAILED",
				message: SWITCHBOT_AUTH_FAILED,
			});
		}
		if (error instanceof SwitchBotRequestError) {
			throw new TRPCError({
				cause: error,
				code: "BAD_REQUEST",
				message: error.message,
			});
		}
		throw new TRPCError({
			cause: error,
			code: "BAD_GATEWAY",
			message: "SwitchBot could not be reached",
		});
	}
}

function toEvent(row: typeof homeEvent.$inferSelect) {
	let detail: unknown = null;
	try {
		detail = JSON.parse(row.detail);
	} catch {
		detail = row.detail;
	}
	return {
		detail,
		deviceId: row.deviceId,
		deviceType: row.deviceType,
		kind: row.kind,
		occurredAt: row.occurredAt,
	};
}

/**
 * The devices at home, through the user's SwitchBot account: what there is,
 * what state it is in, commands, and a log of what happened. SwitchBot has
 * no history of its own, so the log holds what its webhook reported and the
 * commands sent through Mine; a remote pressed in the SwitchBot app is not
 * in it.
 */
export const homeRouter = router({
	/** Whether SwitchBot is linked, and since when. */
	connection: protectedProcedure.query(async ({ ctx }) => {
		const [row] = await ctx.db
			.select({ createdAt: switchbotLink.createdAt })
			.from(switchbotLink)
			.where(eq(switchbotLink.userId, ctx.session.user.id))
			.limit(1);
		return row ? { linked: true, since: row.createdAt } : { linked: false };
	}),

	/**
	 * Links SwitchBot with the token and secret from its app, after checking
	 * them with a call that only reads. Returns the webhook key once; only its
	 * hash is kept, so linking again makes a new one.
	 */
	link: browserProcedure
		.input(
			z.object({
				secret: z.string().trim().min(1).max(200),
				token: z.string().trim().min(1).max(500),
			})
		)
		.mutation(async ({ ctx, input }) => {
			const client = new SwitchBotClient(input, ctx.fetch, ctx.now);
			try {
				await client.listDevices();
			} catch (error) {
				throw new TRPCError({
					cause: error,
					code: "BAD_REQUEST",
					message:
						error instanceof SwitchBotAuthError
							? SWITCHBOT_AUTH_FAILED
							: "SwitchBot could not be reached",
				});
			}
			const webhookKey = generateToken(SWITCHBOT_HOOK_PREFIX);
			const values = {
				secret: input.secret,
				token: input.token,
				webhookKeyHash: await hashToken(webhookKey),
			};
			await ctx.db
				.insert(switchbotLink)
				.values({ ...values, userId: ctx.session.user.id })
				.onConflictDoUpdate({ set: values, target: switchbotLink.userId });
			return { webhookKey };
		}),

	/** Forgets the token and secret. The log is kept until it ages out. */
	unlink: browserProcedure.mutation(async ({ ctx }) => {
		const deleted = await ctx.db
			.delete(switchbotLink)
			.where(eq(switchbotLink.userId, ctx.session.user.id))
			.returning({ userId: switchbotLink.userId });
		return { unlinked: deleted.length > 0 };
	}),

	/**
	 * Asks SwitchBot to send every device's changes to `url`, which must end
	 * with this account's current webhook key.
	 */
	registerWebhook: browserProcedure
		.input(z.object({ url: z.url().max(500) }))
		.mutation(async ({ ctx, input }) => {
			const url = new URL(input.url);
			const key = url.pathname.split("/").at(-1) ?? "";
			const [link] = await ctx.db
				.select({ hash: switchbotLink.webhookKeyHash })
				.from(switchbotLink)
				.where(eq(switchbotLink.userId, ctx.session.user.id))
				.limit(1);
			if (
				url.protocol !== "https:" ||
				!link ||
				link.hash !== (await hashToken(key))
			) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "The address is not this account's webhook",
				});
			}
			return withSwitchBot(ctx, async (client) => {
				await client.setupWebhook(url.toString());
				return { registered: true };
			});
		}),

	devices: protectedProcedure.query(({ ctx }) =>
		withSwitchBot(ctx, (client) => client.listDevices())
	),

	status: protectedProcedure
		.input(z.object({ deviceId: id }))
		.query(({ ctx, input }) =>
			withSwitchBot(ctx, (client) => client.deviceStatus(input.deviceId))
		),

	/** Sends a command and logs it, so the log shows what Mine did. */
	command: protectedProcedure.input(commandInput).mutation(({ ctx, input }) =>
		withSwitchBot(ctx, async (client) => {
			const { deviceId, ...command } = input;
			await client.sendCommand(deviceId, command);
			const now = ctx.now();
			await writeHomeEvent(
				ctx.db,
				{
					detail: JSON.stringify(command),
					deviceId,
					deviceType: null,
					kind: "command",
					occurredAt: now,
					userId: ctx.session.user.id,
				},
				now
			);
			return { sent: true };
		})
	),

	scenes: protectedProcedure.query(({ ctx }) =>
		withSwitchBot(ctx, (client) => client.listScenes())
	),

	runScene: protectedProcedure
		.input(z.object({ sceneId: id }))
		.mutation(({ ctx, input }) =>
			withSwitchBot(ctx, async (client) => {
				await client.executeScene(input.sceneId);
				const now = ctx.now();
				await writeHomeEvent(
					ctx.db,
					{
						detail: JSON.stringify({ command: "executeScene" }),
						deviceId: `scene:${input.sceneId}`,
						deviceType: "Scene",
						kind: "command",
						occurredAt: now,
						userId: ctx.session.user.id,
					},
					now
				);
				return { ran: true };
			})
		),

	/** The log in [from, to), newest first, at most 500. */
	events: protectedProcedure.input(rangeInput).query(async ({ ctx, input }) => {
		const rows = await ctx.db
			.select()
			.from(homeEvent)
			.where(
				and(
					eq(homeEvent.userId, ctx.session.user.id),
					gte(homeEvent.occurredAt, input.from),
					lt(homeEvent.occurredAt, input.to),
					input.deviceId ? eq(homeEvent.deviceId, input.deviceId) : undefined
				)
			)
			// rowid breaks ties, so two events in the same moment stay in order.
			.orderBy(desc(homeEvent.occurredAt), desc(sql`rowid`))
			.limit(MAX_HOME_EVENTS);
		return rows.map(toEvent);
	}),
});
