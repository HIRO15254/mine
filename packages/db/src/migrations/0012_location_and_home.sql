CREATE TABLE `home_event` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`device_id` text NOT NULL,
	`device_type` text,
	`kind` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`detail` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "home_event_kind_check" CHECK("home_event"."kind" in ('state', 'command'))
);
--> statement-breakpoint
CREATE INDEX `home_event_user_idx` ON `home_event` (`user_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `home_event_device_idx` ON `home_event` (`user_id`,`device_id`,`occurred_at`);--> statement-breakpoint
CREATE TABLE `location_point` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`recorded_at` integer NOT NULL,
	`latitude` real NOT NULL,
	`longitude` real NOT NULL,
	`accuracy` real,
	`speed_kmh` real,
	`battery` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "location_point_battery_check" CHECK("location_point"."battery" is null or "location_point"."battery" between 0 and 100)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `location_point_time_idx` ON `location_point` (`user_id`,`recorded_at`);--> statement-breakpoint
CREATE TABLE `switchbot_link` (
	`user_id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`secret` text NOT NULL,
	`webhook_key_hash` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `switchbot_link_webhook_idx` ON `switchbot_link` (`webhook_key_hash`);