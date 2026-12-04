import type { Database } from "@mine/db";

import type { FetchLike } from "./google/calendar";

export interface SessionUser {
	email: string;
	id: string;
	image?: string | null;
	name: string;
}

export type TokenKind = "api-token" | "oauth" | "widget";

export interface Session {
	user: SessionUser;
	/**
	 * How a request without a browser cookie was authenticated: a personal API
	 * token, an OAuth access token issued to an app such as Claude, or the
	 * secret link of the home-screen widget page.
	 */
	via?: TokenKind;
}

export type SessionResolver = () => Promise<Session | null>;

/** Returns a valid Google access token for the signed-in user, or null. */
export type GoogleAccessTokenResolver = () => Promise<string | null>;

export interface Context extends Record<string, unknown> {
	db: Database;
	fetch: FetchLike;
	getGoogleAccessToken: GoogleAccessTokenResolver;
	/** The server's Google Maps Platform key, when one is configured. */
	mapsApiKey: string | null;
	/** Current time in epoch milliseconds; injectable for tests. */
	now: () => number;
	resolveSession: SessionResolver;
}

export interface ContextOptions {
	fetch?: FetchLike;
	getGoogleAccessToken?: GoogleAccessTokenResolver;
	mapsApiKey?: string | null;
	now?: () => number;
}

const noSession: SessionResolver = () => Promise.resolve(null);
const noGoogleToken: GoogleAccessTokenResolver = () => Promise.resolve(null);

export function createContextFactory(
	db: Database,
	resolveSession: SessionResolver = noSession,
	options: ContextOptions = {}
): () => Promise<Context> {
	return () =>
		Promise.resolve({
			db,
			fetch: options.fetch ?? ((input, init) => fetch(input, init)),
			getGoogleAccessToken: options.getGoogleAccessToken ?? noGoogleToken,
			mapsApiKey: options.mapsApiKey || null,
			now: options.now ?? Date.now,
			resolveSession,
		});
}
