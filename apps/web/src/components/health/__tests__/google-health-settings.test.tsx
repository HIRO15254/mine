import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { signInSocial } = vi.hoisted(() => ({
	signInSocial: vi.fn(() => Promise.resolve({ error: null as unknown })),
}));
vi.mock("@/lib/auth-client", () => ({
	authClient: { signIn: { social: signInSocial } },
}));
vi.mock("@/lib/trpc", () => import("../../../__tests__/test-api"));

import { renderWithQuery } from "../../../__tests__/render";
import { api } from "../../../__tests__/test-api";
import { GoogleHealthSettings } from "../google-health-settings";

const SCOPES = ["https://www.googleapis.com/auth/googlehealth.sleep.readonly"];

describe("GoogleHealthSettings", () => {
	beforeEach(() => {
		api.reset();
		signInSocial.mockClear();
	});

	it("signs in with Google again asking for the Google Health scopes", async () => {
		api.stub("health.connection", () => ({
			connected: false,
			missing: SCOPES,
			scopes: SCOPES,
		}));
		renderWithQuery(<GoogleHealthSettings />);

		const connect = await screen.findByRole("button", {
			name: "Google Health とつなぐ",
		});
		await waitFor(() => expect(connect).toBeEnabled());
		await userEvent.click(connect);

		expect(signInSocial).toHaveBeenCalledWith(
			expect.objectContaining({ provider: "google", scopes: SCOPES })
		);
		expect(
			screen.queryByText("Google Health とつながっています")
		).not.toBeInTheDocument();
	});

	it("shows the link and lets the user link again", async () => {
		api.stub("health.connection", () => ({
			connected: true,
			missing: [],
			scopes: SCOPES,
		}));
		signInSocial.mockResolvedValueOnce({ error: { message: "no" } });
		renderWithQuery(<GoogleHealthSettings />);

		expect(
			await screen.findByText("Google Health とつながっています")
		).toBeInTheDocument();
		const again = screen.getByRole("button", { name: "つなぎ直す" });
		await waitFor(() => expect(again).toBeEnabled());
		await userEvent.click(again);
		await waitFor(() => expect(again).toBeEnabled());
	});
});
