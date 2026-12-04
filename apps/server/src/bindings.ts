export type Bindings = Omit<Env, "CORS_ORIGIN"> & {
	ALLOWED_EMAILS?: string;
	BETTER_AUTH_SECRET: string;
	BETTER_AUTH_URL: string;
	CORS_ORIGIN: string;
	GOOGLE_CLIENT_ID: string;
	GOOGLE_CLIENT_SECRET: string;
	/** Places API (New) key for place suggestions; optional. */
	GOOGLE_MAPS_API_KEY?: string;
};
