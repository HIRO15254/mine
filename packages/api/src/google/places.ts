import type { FetchLike } from "./calendar";

const AUTOCOMPLETE_URL = "https://places.googleapis.com/v1/places:autocomplete";

/** A place offered while typing a location. */
export interface PlaceSuggestion {
	/** The rest of the address, such as the city; empty when Google has none. */
	address: string;
	id: string;
	name: string;
	/** What the event's location becomes when picked: name, then address. */
	text: string;
}

interface AutocompleteResponse {
	suggestions?: Array<{
		placePrediction?: {
			placeId?: string;
			structuredFormat?: {
				mainText?: { text?: string };
				secondaryText?: { text?: string };
			};
			text?: { text?: string };
		};
	}>;
}

/**
 * Places API (New) autocomplete, in Japanese with Japan preferred. The
 * session token groups one typing session for Google's billing.
 */
export async function suggestPlaces(
	fetchFn: FetchLike,
	apiKey: string,
	input: { query: string; sessionToken?: string }
): Promise<PlaceSuggestion[]> {
	const response = await fetchFn(AUTOCOMPLETE_URL, {
		body: JSON.stringify({
			input: input.query,
			languageCode: "ja",
			regionCode: "jp",
			...(input.sessionToken ? { sessionToken: input.sessionToken } : {}),
		}),
		headers: {
			"Content-Type": "application/json",
			"X-Goog-Api-Key": apiKey,
		},
		method: "POST",
	});
	if (!response.ok) {
		throw new Error(`Places autocomplete failed with ${response.status}`);
	}
	const data = (await response.json()) as AutocompleteResponse;
	return (data.suggestions ?? []).flatMap((suggestion) => {
		const place = suggestion.placePrediction;
		const name =
			place?.structuredFormat?.mainText?.text ?? place?.text?.text ?? "";
		if (!(place?.placeId && name)) {
			return [];
		}
		const address = place.structuredFormat?.secondaryText?.text ?? "";
		return [
			{
				address,
				id: place.placeId,
				name,
				text: address ? `${name}, ${address}` : name,
			},
		];
	});
}
