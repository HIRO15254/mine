import { recordSwitchBotWebhook, webhookOwner } from "@mine/api/home/events";
import { isEmailAllowed, parseAllowedEmails } from "@mine/auth/allowlist";
import { createDb } from "@mine/db";
import { Hono } from "hono";

import type { AppEnv } from "../http";
import { readJson } from "../http";

/**
 * Webhooks other services call. They cannot sign in, so the secret in the
 * address is their only credential; an unknown one gets a 404, the same as a
 * page that does not exist.
 */
export const hookRoutes = new Hono<AppEnv>();

hookRoutes.post("/hooks/switchbot/:key", async (context) => {
	const db = createDb(context.env.DB);
	const owner = await webhookOwner(db, context.req.param("key"));
	if (
		!(
			owner &&
			isEmailAllowed(
				owner.email,
				parseAllowedEmails(context.env.ALLOWED_EMAILS)
			)
		)
	) {
		return context.json({ error: "Not found" }, 404);
	}
	let body: unknown;
	try {
		body = await readJson(context.req.raw);
	} catch {
		return context.json({ error: "Invalid JSON" }, 400);
	}
	const stored = await recordSwitchBotWebhook(db, owner, body, Date.now());
	// SwitchBot retries anything but a success, so a payload we cannot use is
	// still acknowledged; it would only come back the same.
	return context.json({ stored });
});
