import type { FetchLike } from "./calendar";

const API_BASE = "https://health.googleapis.com/v4/users/me/dataTypes";
const PREFIX = "https://www.googleapis.com/auth/googlehealth.";

/**
 * Read-only access to the Fitbit data that Google Health keeps: activity,
 * heart and body measurements, and sleep. Asked for only when the user links
 * Google Health from the settings page, on top of the calendar scopes.
 */
export const GOOGLE_HEALTH_SCOPES = [
	`${PREFIX}activity_and_fitness.readonly`,
	`${PREFIX}health_metrics_and_measurements.readonly`,
	`${PREFIX}sleep.readonly`,
];

const SERVICE_DISABLED =
	/SERVICE_DISABLED|has not been used in project|is disabled/;
const INSUFFICIENT_SCOPE = /insufficient/i;

/** Google rejected the token or it lacks the Google Health scopes. */
export class GoogleHealthAuthError extends Error {
	constructor(message = "Google Health access is not authorized") {
		super(message);
		this.name = "GoogleHealthAuthError";
	}
}

/** The Google Health API is not enabled in the server's Google Cloud project. */
export class GoogleHealthDisabledError extends Error {
	constructor(message = "The Google Health API is not enabled") {
		super(message);
		this.name = "GoogleHealthDisabledError";
	}
}

/** Google Health refused a request it understood (bad filter, no data access). */
export class GoogleHealthRequestError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = "GoogleHealthRequestError";
		this.status = status;
	}
}

export interface CivilDate {
	day: number;
	month: number;
	year: number;
}

export interface CivilDateTime {
	date: CivilDate;
}

export interface TimeInterval {
	civilEndTime?: CivilDateTime;
	civilStartTime?: CivilDateTime;
	endTime: string;
	startTime: string;
}

/** One day's totals; at most one of the value fields is set. */
export interface DailyRollup {
	activeZoneMinutes?: {
		sumInCardioHeartZone?: string;
		sumInFatBurnHeartZone?: string;
		sumInPeakHeartZone?: string;
	};
	civilEndTime?: CivilDateTime;
	civilStartTime: CivilDateTime;
	distance?: { millimetersSum?: string };
	floors?: { countSum?: string };
	heartRate?: {
		beatsPerMinuteAvg?: number;
		beatsPerMinuteMax?: number;
		beatsPerMinuteMin?: number;
	};
	steps?: { countSum?: string };
	totalCalories?: { kcalSum?: number };
}

export interface SleepStageSummary {
	minutes?: string;
	type?: string;
}

/** A recorded data point; at most one of the value fields is set. */
export interface HealthDataPoint {
	dailyHeartRateVariability?: {
		averageHeartRateVariabilityMilliseconds?: number;
		date: CivilDate;
	};
	dailyOxygenSaturation?: { averagePercentage?: number; date: CivilDate };
	dailyRestingHeartRate?: { beatsPerMinute?: string; date: CivilDate };
	heartRate?: {
		beatsPerMinute?: string;
		sampleTime: { physicalTime: string };
	};
	name?: string;
	sleep?: {
		interval: TimeInterval;
		summary?: {
			minutesAsleep?: string;
			minutesAwake?: string;
			stagesSummary?: SleepStageSummary[];
		};
	};
}

interface RollupPage {
	nextPageToken?: string;
	rollupDataPoints?: DailyRollup[];
}

interface ListPage {
	dataPoints?: HealthDataPoint[];
	nextPageToken?: string;
}

/** `YYYY-MM-DD` as Google's civil date. */
export function civilDate(key: string): CivilDate {
	const [year, month, day] = key.split("-").map(Number) as [
		number,
		number,
		number,
	];
	return { day, month, year };
}

/** A civil date as `YYYY-MM-DD`. */
export function dateKey(date: CivilDate): string {
	return `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}

async function failure(response: Response): Promise<Error> {
	const text = await response.text().catch(() => "");
	if (response.status === 401) {
		return new GoogleHealthAuthError();
	}
	if (response.status === 403 && SERVICE_DISABLED.test(text)) {
		return new GoogleHealthDisabledError();
	}
	if (response.status === 403 && INSUFFICIENT_SCOPE.test(text)) {
		return new GoogleHealthAuthError("Google Health access is missing a scope");
	}
	if (response.status === 400 || response.status === 403) {
		return new GoogleHealthRequestError(response.status, readMessage(text));
	}
	return new Error(`Google Health answered ${response.status}`);
}

function readMessage(text: string): string {
	try {
		const body = JSON.parse(text) as { error?: { message?: string } };
		return body.error?.message ?? "Google Health refused the request";
	} catch {
		return "Google Health refused the request";
	}
}

export function createGoogleHealthClient(
	accessToken: string,
	fetchFn: FetchLike = (input, init) => fetch(input, init)
) {
	async function send<T>(url: URL, body?: unknown): Promise<T> {
		const response = await fetchFn(url, {
			headers: {
				Authorization: `Bearer ${accessToken}`,
				...(body === undefined ? {} : { "Content-Type": "application/json" }),
			},
			...(body === undefined
				? {}
				: { body: JSON.stringify(body), method: "POST" }),
		});
		if (!response.ok) {
			throw await failure(response);
		}
		return (await response.json()) as T;
	}

	/**
	 * One total per day from `from` through `to` (inclusive, `YYYY-MM-DD`), in
	 * the user's own days. Heart rate and calories take 14 days at most.
	 */
	async function dailyRollUp(
		dataType: string,
		from: string,
		toExclusive: string
	): Promise<DailyRollup[]> {
		const url = new URL(`${API_BASE}/${dataType}/dataPoints:dailyRollUp`);
		const days: DailyRollup[] = [];
		let pageToken: string | undefined;
		do {
			const page: RollupPage = await send(url, {
				range: {
					end: { date: civilDate(toExclusive) },
					start: { date: civilDate(from) },
				},
				windowSizeDays: 1,
				...(pageToken ? { pageToken } : {}),
			});
			days.push(...(page.rollupDataPoints ?? []));
			pageToken = page.nextPageToken || undefined;
		} while (pageToken);
		return days;
	}

	/** Recorded points matching an AIP-160 filter, up to `maxPages` pages. */
	async function list(
		dataType: string,
		filter: string,
		options: { maxPages?: number; pageSize?: number } = {}
	): Promise<{ complete: boolean; points: HealthDataPoint[] }> {
		const points: HealthDataPoint[] = [];
		let pageToken: string | undefined;
		let pages = 0;
		do {
			const url = new URL(`${API_BASE}/${dataType}/dataPoints`);
			url.searchParams.set("filter", filter);
			if (options.pageSize) {
				url.searchParams.set("pageSize", String(options.pageSize));
			}
			if (pageToken) {
				url.searchParams.set("pageToken", pageToken);
			}
			const page: ListPage = await send(url);
			points.push(...(page.dataPoints ?? []));
			pageToken = page.nextPageToken || undefined;
			pages += 1;
		} while (pageToken && pages < (options.maxPages ?? 10));
		return { complete: !pageToken, points };
	}

	return { dailyRollUp, list };
}

export type GoogleHealthClient = ReturnType<typeof createGoogleHealthClient>;
