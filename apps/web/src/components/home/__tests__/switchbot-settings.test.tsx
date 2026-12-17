import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/trpc", () => import("../../../__tests__/test-api"));
vi.mock("@mine/env/web", () => ({
	env: { VITE_SERVER_URL: "https://api.example.test" },
}));

import { renderWithQuery, useDesktopLayout } from "../../../__tests__/render";
import { api } from "../../../__tests__/test-api";
import { SwitchBotSettings } from "../switchbot-settings";

describe("SwitchBotSettings", () => {
	beforeEach(() => api.reset());

	it("links with the token and secret and points the webhook at Mine", async () => {
		useDesktopLayout();
		api.stub("home.link", () => {
			api.stub("home.connection", () => ({
				linked: true,
				since: new Date(),
			}));
			return { webhookKey: "mine_sb_key" };
		});
		api.stub("home.registerWebhook", () => ({ registered: true }));
		renderWithQuery(<SwitchBotSettings />);

		const connect = await screen.findByRole("button", { name: "つなぐ" });
		expect(connect).toBeDisabled();
		await userEvent.type(screen.getByLabelText("トークン"), " tok ");
		await userEvent.type(screen.getByLabelText("シークレット"), "sec");
		await userEvent.click(connect);

		await waitFor(() =>
			expect(api.calls("home.registerWebhook")).toEqual([
				{ url: "https://api.example.test/hooks/switchbot/mine_sb_key" },
			])
		);
		expect(api.calls("home.link")).toEqual([{ secret: "sec", token: "tok" }]);
		expect(
			await screen.findByText("SwitchBot とつながっています")
		).toBeInTheDocument();

		await userEvent.click(screen.getByRole("button", { name: "つなぎ直す" }));
		expect(screen.getByLabelText("トークン")).toHaveValue("");
	});

	it("unlinks after a second press", async () => {
		useDesktopLayout();
		api.stub("home.connection", () => ({ linked: true, since: new Date() }));
		api.stub("home.unlink", () => {
			api.stub("home.connection", () => ({ linked: false }));
			return { unlinked: true };
		});
		renderWithQuery(<SwitchBotSettings />);

		await userEvent.click(await screen.findByRole("button", { name: "削除" }));
		await userEvent.click(
			screen.getByRole("button", { name: "もう一度押して削除" })
		);

		expect(
			await screen.findByRole("button", { name: "つなぐ" })
		).toBeInTheDocument();
		expect(api.calls("home.unlink")).toHaveLength(1);
	});

	it("says so when SwitchBot refuses", async () => {
		useDesktopLayout();
		api.stub("home.link", () => {
			throw new Error("SWITCHBOT_AUTH_FAILED");
		});
		renderWithQuery(<SwitchBotSettings />);

		await userEvent.type(await screen.findByLabelText("トークン"), "t");
		await userEvent.type(screen.getByLabelText("シークレット"), "s");
		await userEvent.click(screen.getByRole("button", { name: "つなぐ" }));

		await waitFor(() => expect(api.calls("home.link")).toHaveLength(1));
		expect(api.calls("home.registerWebhook")).toEqual([]);
		expect(screen.getByLabelText("トークン")).toHaveValue("t");
	});
});
