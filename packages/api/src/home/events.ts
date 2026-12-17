import { user } from "@mine/db/schema/auth";
import { homeEvent, switchbotLink } from "@mine/db/schema/life";
import { and, eq, lt } from "drizzle-orm";
import { z } from "zod";

import type { Context } from "../context";
import { DAY } from "../time/schema";
import { hashToken } from "../tokens";

/** The secret in a SwitchBot webhook address (`/hooks/switchbot/<key>`). */
export const SWITCHBOT_HOOK_PREFIX = "mine_sb_";
/** Events older than this are deleted when a new one is written. */
export const HOME_EVENT_RETENTION_MS = 90 * DAY;
/** The longest span one call may list. */
export const MAX_HOME_EVENT_SPAN = 31 * DAY;
export const MAX_HOME_EVENTS = 500;

const MAC_SEPARATORS = /[:-]/g;
/** Below this a time is epoch seconds, not milliseconds. */
const SECONDS_LIMIT = 100_000_000_000;

/** What SwitchBot posts to the webhook; anything else in it is kept as is. */
const webhookPayload = z.object({
	context: z
		.object({
			deviceMac: z.string().optional(),
			deviceType: z.string().optional(),
			sceneId: z.string().optional(),
			timeOfSample: z.number().optional(),
		})
		.loose(),
	eventType: z.string().optional(),
});

/** SwitchBot's device id is the MAC address in capitals with no separators. */
export function deviceIdFromMac(mac: string): string {
	return mac.replace(MAC_SEPARATORS, "").toUpperCase();
}

function sampleTime(value: number | undefined, now: number): number {
	if (!value || value <= 0) {
		return now;
	}
	const ms = value < SECONDS_LIMIT ? value * 1000 : value;
	// A device clock far ahead would sort the event above everything else.
	return Math.min(ms, now);
}

type Db = Context["db"];

/** Writes one event and drops the user's events past the retention. */
export async function writeHomeEvent(
	db: Db,
	event: Omit<typeof homeEvent.$inferInsert, "id">,
	now: number
) {
	await db.batch([
		db.insert(homeEvent).values({ ...event, id: crypto.randomUUID() }),
		db
			.delete(homeEvent)
			.where(
				and(
					eq(homeEvent.userId, event.userId),
					lt(homeEvent.occurredAt, now - HOME_EVENT_RETENTION_MS)
				)
			),
	]);
}

/**
 * Owner of a webhook key, or null. The key is the only proof the post came
 * from SwitchBot, so only its hash is kept, like an API token.
 */
export async function webhookOwner(db: Db, key: string) {
	if (!key.startsWith(SWITCHBOT_HOOK_PREFIX)) {
		return null;
	}
	const [row] = await db
		.select({ email: user.email, id: user.id })
		.from(switchbotLink)
		.innerJoin(user, eq(user.id, switchbotLink.userId))
		.where(eq(switchbotLink.webhookKeyHash, await hashToken(key)))
		.limit(1);
	return row ?? null;
}

/** Stores what SwitchBot posted for the owner of the key. */
export async function recordSwitchBotWebhook(
	db: Db,
	owner: { id: string },
	body: unknown,
	now: number
): Promise<boolean> {
	const parsed = webhookPayload.safeParse(body);
	if (!parsed.success) {
		return false;
	}
	const { context, eventType } = parsed.data;
	let deviceId: string | null = null;
	if (context.deviceMac) {
		deviceId = deviceIdFromMac(context.deviceMac);
	} else if (context.sceneId) {
		deviceId = `scene:${context.sceneId}`;
	}
	if (!deviceId) {
		return false;
	}
	await writeHomeEvent(
		db,
		{
			detail: JSON.stringify({ ...context, eventType }),
			deviceId,
			deviceType: context.deviceType ?? null,
			kind: "state",
			occurredAt: sampleTime(context.timeOfSample, now),
			userId: owner.id,
		},
		now
	);
	return true;
}
