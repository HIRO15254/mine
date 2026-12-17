import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { user } from "./auth";
import { createdAt, updatedAt } from "./columns";

/*
 * Records the user's own devices send about their day, kept by kind: where
 * the phone was, and what happened to the devices at home. Each kind has its
 * own table, its own way in and its own retention (see `docs/domain.ja.md`).
 */

/**
 * Where the phone was. A point is sent by MacroDroid; a repeated send of the
 * same moment is dropped by the unique index.
 */
export const locationPoint = sqliteTable(
	"location_point",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** Epoch milliseconds when the phone took the fix. */
		recordedAt: integer("recorded_at").notNull(),
		latitude: real("latitude").notNull(),
		longitude: real("longitude").notNull(),
		/** Metres, as the phone estimated it. */
		accuracy: real("accuracy"),
		speedKmh: real("speed_kmh"),
		/** Battery percent at the time, 0 to 100. */
		battery: integer("battery"),
		createdAt: createdAt(),
	},
	(table) => [
		uniqueIndex("location_point_time_idx").on(table.userId, table.recordedAt),
		check(
			"location_point_battery_check",
			sql`${table.battery} is null or ${table.battery} between 0 and 100`
		),
	]
);

export const HOME_EVENT_KINDS = ["state", "command"] as const;
export type HomeEventKind = (typeof HOME_EVENT_KINDS)[number];

/**
 * What happened to a SwitchBot device: a change SwitchBot reported to the
 * webhook (`state`), or a command sent through Mine (`command`). Devices
 * operated from the SwitchBot app without a webhook are not seen here.
 */
export const homeEvent = sqliteTable(
	"home_event",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		deviceId: text("device_id").notNull(),
		deviceType: text("device_type"),
		kind: text("kind", { enum: HOME_EVENT_KINDS }).notNull(),
		/** Epoch milliseconds. */
		occurredAt: integer("occurred_at").notNull(),
		/** JSON: the webhook's context, or the command and its parameter. */
		detail: text("detail").notNull(),
		createdAt: createdAt(),
	},
	(table) => [
		check("home_event_kind_check", sql`${table.kind} in ('state', 'command')`),
		index("home_event_user_idx").on(table.userId, table.occurredAt),
		index("home_event_device_idx").on(
			table.userId,
			table.deviceId,
			table.occurredAt
		),
	]
);

/**
 * The user's SwitchBot account: the token and secret from the SwitchBot app,
 * and the hash of the secret webhook address (`/hooks/switchbot/<key>`). At
 * most one per user.
 */
export const switchbotLink = sqliteTable(
	"switchbot_link",
	{
		userId: text("user_id")
			.primaryKey()
			.references(() => user.id, { onDelete: "cascade" }),
		token: text("token").notNull(),
		secret: text("secret").notNull(),
		webhookKeyHash: text("webhook_key_hash").notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
	},
	(table) => [
		uniqueIndex("switchbot_link_webhook_idx").on(table.webhookKeyHash),
	]
);
