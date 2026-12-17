import type { FetchLike } from "../google/calendar";

/*
 * SwitchBot API v1.1. Every request is signed with the token and secret the
 * user copied from the SwitchBot app: sign = base64(HMAC-SHA256(secret,
 * token + t + nonce)). The account may call it 10,000 times a day.
 */

const API_BASE = "https://api.switch-bot.com/v1.1";
const SUCCESS = 100;

/** SwitchBot did not accept the token and secret. */
export class SwitchBotAuthError extends Error {
	constructor(message = "SwitchBot rejected the token") {
		super(message);
		this.name = "SwitchBotAuthError";
	}
}

/** SwitchBot answered, but refused or failed the request. */
export class SwitchBotRequestError extends Error {
	readonly statusCode: number;

	constructor(statusCode: number, message: string) {
		super(message);
		this.name = "SwitchBotRequestError";
		this.statusCode = statusCode;
	}
}

/** What SwitchBot's status codes mean, for messages Claude can act on. */
const STATUS_TEXT: Record<number, string> = {
	151: "This device type does not support that command",
	152: "Device not found",
	160: "Command not supported by this device",
	161: "Device is offline",
	171: "The hub this device uses is offline",
	190: "SwitchBot refused the request (wrong parameter, or the daily limit was reached)",
};

export interface SwitchBotCredentials {
	secret: string;
	token: string;
}

export interface SwitchBotDevice {
	/** The hub it reaches the internet through, when it has one. */
	hubId: string | null;
	id: string;
	name: string;
	/** True for an infrared remote learned by a hub (TV, air conditioner…). */
	remote: boolean;
	type: string;
}

export interface SwitchBotScene {
	id: string;
	name: string;
}

export interface SwitchBotCommand {
	command: string;
	/** "command" for most; "customize" for a button the user taught a remote. */
	commandType?: "command" | "customize";
	parameter?: unknown;
}

function base64(bytes: ArrayBuffer): string {
	return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

/** The four headers SwitchBot checks on every request. */
export async function signedHeaders(
	{ secret, token }: SwitchBotCredentials,
	now: number,
	nonce: string
): Promise<Record<string, string>> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ hash: "SHA-256", name: "HMAC" },
		false,
		["sign"]
	);
	const t = String(now);
	const sign = await crypto.subtle.sign(
		"HMAC",
		key,
		new TextEncoder().encode(`${token}${t}${nonce}`)
	);
	return {
		Authorization: token,
		"Content-Type": "application/json; charset=utf8",
		nonce,
		sign: base64(sign),
		t,
	};
}

interface RawDevice {
	deviceId: string;
	deviceName?: string;
	deviceType?: string;
	hubDeviceId?: string;
	remoteType?: string;
}

function toDevice(raw: RawDevice, remote: boolean): SwitchBotDevice {
	const hub = raw.hubDeviceId && raw.hubDeviceId !== "000000000000";
	return {
		hubId: hub ? (raw.hubDeviceId ?? null) : null,
		id: raw.deviceId,
		name: raw.deviceName ?? raw.deviceId,
		remote,
		type: (remote ? raw.remoteType : raw.deviceType) ?? "Unknown",
	};
}

export class SwitchBotClient {
	private readonly credentials: SwitchBotCredentials;
	private readonly fetch: FetchLike;
	private readonly now: () => number;

	constructor(
		credentials: SwitchBotCredentials,
		fetch: FetchLike,
		now: () => number
	) {
		this.credentials = credentials;
		this.fetch = fetch;
		this.now = now;
	}

	private async request<T>(
		path: string,
		init: { body?: unknown; method?: "GET" | "POST" } = {}
	): Promise<T> {
		const headers = await signedHeaders(
			this.credentials,
			this.now(),
			crypto.randomUUID()
		);
		const response = await this.fetch(`${API_BASE}${path}`, {
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
			headers,
			method: init.method ?? "GET",
		});
		if (response.status === 401 || response.status === 403) {
			throw new SwitchBotAuthError();
		}
		const payload = (await response.json().catch(() => null)) as {
			body?: T;
			message?: string;
			statusCode?: number;
		} | null;
		if (!(response.ok && payload)) {
			throw new Error(`SwitchBot answered ${response.status}`);
		}
		if (payload.statusCode !== SUCCESS) {
			const code = payload.statusCode ?? 0;
			throw new SwitchBotRequestError(
				code,
				STATUS_TEXT[code] ?? payload.message ?? `SwitchBot error ${code}`
			);
		}
		return payload.body as T;
	}

	/** Devices and learned infrared remotes, in the order the app lists them. */
	async listDevices(): Promise<SwitchBotDevice[]> {
		const body = await this.request<{
			deviceList?: RawDevice[];
			infraredRemoteList?: RawDevice[];
		}>("/devices");
		return [
			...(body.deviceList ?? []).map((raw) => toDevice(raw, false)),
			...(body.infraredRemoteList ?? []).map((raw) => toDevice(raw, true)),
		];
	}

	/** What the device reports now: power, temperature, battery… */
	deviceStatus(deviceId: string): Promise<Record<string, unknown>> {
		return this.request(`/devices/${encodeURIComponent(deviceId)}/status`);
	}

	async sendCommand(deviceId: string, command: SwitchBotCommand) {
		await this.request(`/devices/${encodeURIComponent(deviceId)}/commands`, {
			body: {
				command: command.command,
				commandType: command.commandType ?? "command",
				parameter: command.parameter ?? "default",
			},
			method: "POST",
		});
	}

	async listScenes(): Promise<SwitchBotScene[]> {
		const body =
			await this.request<Array<{ sceneId: string; sceneName?: string }>>(
				"/scenes"
			);
		return (body ?? []).map((scene) => ({
			id: scene.sceneId,
			name: scene.sceneName ?? scene.sceneId,
		}));
	}

	async executeScene(sceneId: string) {
		await this.request(`/scenes/${encodeURIComponent(sceneId)}/execute`, {
			method: "POST",
		});
	}

	/** Points the account's webhook at `url`; SwitchBot keeps one per account. */
	async setupWebhook(url: string) {
		await this.request("/webhook/setupWebhook", {
			body: { action: "setupWebhook", deviceList: "ALL", url },
			method: "POST",
		});
	}
}
