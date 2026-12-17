import {
	type DailyRollup,
	dateKey,
	type GoogleHealthClient,
	GoogleHealthRequestError,
	type HealthDataPoint,
} from "../google/health";
import { addDays } from "../tasks/dates";

/** Heart rate and calories roll up 14 days at most, so every range does. */
export const MAX_HEALTH_DAYS = 14;
/** Intraday heart rate is read for a day at most. */
export const MAX_HEART_RATE_SPAN = 86_400_000;

export interface SleepNight {
	/** Minutes in each stage of the main sleep; null where not recorded. */
	deepMinutes: number | null;
	/** End of the main (longest) sleep, epoch ms. */
	end: number;
	lightMinutes: number | null;
	/** Asleep across every sleep that ended this day, naps included. */
	minutesAsleep: number;
	minutesAwake: number;
	remMinutes: number | null;
	/** How many separate sleeps ended this day. */
	sessions: number;
	/** Start of the main (longest) sleep, epoch ms. */
	start: number;
}

export interface HealthDay {
	activeZoneMinutes: number | null;
	caloriesKcal: number | null;
	/** `YYYY-MM-DD` in the user's own days. */
	date: string;
	distanceKm: number | null;
	floors: number | null;
	heartRate: { avg: number; max: number; min: number } | null;
	hrvMs: number | null;
	restingHeartRate: number | null;
	/** Sleep that ended on this day. */
	sleep: SleepNight | null;
	spo2Percent: number | null;
	steps: number | null;
}

export interface HealthDays {
	days: HealthDay[];
	/** Kinds of data Google Health would not give, with its reason. */
	unavailable: { kind: string; reason: string }[];
}

const ROLLUP_KINDS = [
	"steps",
	"distance",
	"floors",
	"total-calories",
	"active-zone-minutes",
	"heart-rate",
] as const;

function int(value: string | undefined): number | null {
	if (value === undefined) {
		return null;
	}
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function round(value: number | undefined, digits = 0): number | null {
	if (value === undefined || !Number.isFinite(value)) {
		return null;
	}
	const scale = 10 ** digits;
	return Math.round(value * scale) / scale;
}

function emptyDay(date: string): HealthDay {
	return {
		activeZoneMinutes: null,
		caloriesKcal: null,
		date,
		distanceKm: null,
		floors: null,
		heartRate: null,
		hrvMs: null,
		restingHeartRate: null,
		sleep: null,
		spo2Percent: null,
		steps: null,
	};
}

function applyRollup(day: HealthDay, rollup: DailyRollup) {
	if (rollup.steps) {
		day.steps = int(rollup.steps.countSum) ?? 0;
	}
	if (rollup.distance) {
		const mm = int(rollup.distance.millimetersSum) ?? 0;
		day.distanceKm = Math.round(mm / 10_000) / 100;
	}
	if (rollup.floors) {
		day.floors = int(rollup.floors.countSum) ?? 0;
	}
	if (rollup.totalCalories) {
		day.caloriesKcal = round(rollup.totalCalories.kcalSum);
	}
	if (rollup.activeZoneMinutes) {
		const zones = rollup.activeZoneMinutes;
		day.activeZoneMinutes =
			(int(zones.sumInFatBurnHeartZone) ?? 0) +
			(int(zones.sumInCardioHeartZone) ?? 0) +
			(int(zones.sumInPeakHeartZone) ?? 0);
	}
	const heart = rollup.heartRate;
	if (
		heart?.beatsPerMinuteAvg !== undefined &&
		heart.beatsPerMinuteMax !== undefined &&
		heart.beatsPerMinuteMin !== undefined
	) {
		day.heartRate = {
			avg: Math.round(heart.beatsPerMinuteAvg),
			max: Math.round(heart.beatsPerMinuteMax),
			min: Math.round(heart.beatsPerMinuteMin),
		};
	}
}

function applyDaily(byDate: Map<string, HealthDay>, point: HealthDataPoint) {
	const resting = point.dailyRestingHeartRate;
	if (resting) {
		const day = byDate.get(dateKey(resting.date));
		if (day) {
			day.restingHeartRate = int(resting.beatsPerMinute);
		}
	}
	const hrv = point.dailyHeartRateVariability;
	if (hrv) {
		const day = byDate.get(dateKey(hrv.date));
		if (day) {
			day.hrvMs = round(hrv.averageHeartRateVariabilityMilliseconds, 1);
		}
	}
	const spo2 = point.dailyOxygenSaturation;
	if (spo2) {
		const day = byDate.get(dateKey(spo2.date));
		if (day) {
			day.spo2Percent = round(spo2.averagePercentage, 1);
		}
	}
}

function stageMinutes(
	stages: { minutes?: string; type?: string }[] | undefined,
	type: string
): number | null {
	const stage = stages?.find((entry) => entry.type === type);
	return stage ? int(stage.minutes) : null;
}

function applySleep(byDate: Map<string, HealthDay>, point: HealthDataPoint) {
	const sleep = point.sleep;
	const ended = sleep?.interval.civilEndTime?.date;
	if (!(sleep && ended)) {
		return;
	}
	const day = byDate.get(dateKey(ended));
	if (!day) {
		return;
	}
	const start = Date.parse(sleep.interval.startTime);
	const end = Date.parse(sleep.interval.endTime);
	const asleep = int(sleep.summary?.minutesAsleep) ?? 0;
	const awake = int(sleep.summary?.minutesAwake) ?? 0;
	const stages = sleep.summary?.stagesSummary;
	const current = day.sleep;
	const isMain = !current || end - start > current.end - current.start;
	day.sleep = {
		deepMinutes: isMain
			? stageMinutes(stages, "DEEP")
			: (current?.deepMinutes ?? null),
		end: isMain ? end : (current?.end ?? end),
		lightMinutes: isMain
			? stageMinutes(stages, "LIGHT")
			: (current?.lightMinutes ?? null),
		minutesAsleep: (current?.minutesAsleep ?? 0) + asleep,
		minutesAwake: (current?.minutesAwake ?? 0) + awake,
		remMinutes: isMain
			? stageMinutes(stages, "REM")
			: (current?.remMinutes ?? null),
		sessions: (current?.sessions ?? 0) + 1,
		start: isMain ? start : (current?.start ?? start),
	};
}

function dateFilter(field: string, from: string, toExclusive: string): string {
	return `${field} >= "${from}" AND ${field} < "${toExclusive}"`;
}

/**
 * Each day's activity, heart and sleep from `from` through `to` (inclusive).
 * A kind Google Health refuses with a request error is listed in
 * `unavailable` and left null; a missing scope or a disabled API throws.
 */
export async function readHealthDays(
	client: GoogleHealthClient,
	from: string,
	to: string
): Promise<HealthDays> {
	const toExclusive = addDays(to, 1);
	const byDate = new Map<string, HealthDay>();
	for (let date = from; date < toExclusive; date = addDays(date, 1)) {
		byDate.set(date, emptyDay(date));
	}

	const jobs: { kind: string; run: () => Promise<void> }[] = [
		...ROLLUP_KINDS.map((kind) => ({
			kind,
			run: async () => {
				for (const rollup of await client.dailyRollUp(
					kind,
					from,
					toExclusive
				)) {
					const day = byDate.get(dateKey(rollup.civilStartTime.date));
					if (day) {
						applyRollup(day, rollup);
					}
				}
			},
		})),
		...(
			[
				["daily-resting-heart-rate", "daily_resting_heart_rate"],
				["daily-heart-rate-variability", "daily_heart_rate_variability"],
				["daily-oxygen-saturation", "daily_oxygen_saturation"],
			] as const
		).map(([kind, field]) => ({
			kind,
			run: async () => {
				const { points } = await client.list(
					kind,
					dateFilter(`${field}.date`, from, toExclusive)
				);
				for (const point of points) {
					applyDaily(byDate, point);
				}
			},
		})),
		{
			kind: "sleep",
			run: async () => {
				const { points } = await client.list(
					"sleep",
					dateFilter("sleep.interval.civil_end_time", from, toExclusive),
					{ pageSize: 25 }
				);
				for (const point of points) {
					applySleep(byDate, point);
				}
			},
		},
	];

	const results = await Promise.allSettled(jobs.map((job) => job.run()));
	const unavailable: HealthDays["unavailable"] = [];
	for (const [index, result] of results.entries()) {
		if (result.status === "fulfilled") {
			continue;
		}
		if (result.reason instanceof GoogleHealthRequestError) {
			unavailable.push({
				kind: jobs[index]?.kind ?? "unknown",
				reason: result.reason.message,
			});
			continue;
		}
		throw result.reason;
	}
	return { days: [...byDate.values()], unavailable };
}

export interface HeartRateSample {
	/** Epoch ms. */
	at: number;
	bpm: number;
}

/** Heart-rate samples between two instants, oldest first. */
export async function readHeartRate(
	client: GoogleHealthClient,
	from: number,
	to: number
): Promise<{ complete: boolean; samples: HeartRateSample[] }> {
	const field = "heart_rate.sample_time.physical_time";
	const { complete, points } = await client.list(
		"heart-rate",
		`${field} >= "${new Date(from).toISOString()}" AND ${field} < "${new Date(to).toISOString()}"`,
		{ maxPages: 3, pageSize: 10_000 }
	);
	const samples: HeartRateSample[] = [];
	for (const point of points) {
		const heart = point.heartRate;
		const bpm = int(heart?.beatsPerMinute);
		const at = heart ? Date.parse(heart.sampleTime.physicalTime) : Number.NaN;
		if (bpm !== null && Number.isFinite(at)) {
			samples.push({ at, bpm });
		}
	}
	samples.sort((a, b) => a.at - b.at);
	return { complete, samples };
}
