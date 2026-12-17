import { env } from "@mine/env/web";
import { IconHome, IconPlugConnected } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";

import { ConfirmDeleteButton } from "@/components/tasks/confirm-delete-button";
import { Button } from "@/components/ui/button/button";
import { Field } from "@/components/ui/field/field";
import { Input } from "@/components/ui/input/input";
import { useControlSize } from "@/hooks/use-media-query";
import { trpc } from "@/lib/trpc";

/** Where SwitchBot posts device changes; the key is its only credential. */
export function switchBotWebhookUrl(key: string): string {
	return `${env.VITE_SERVER_URL}/hooks/switchbot/${key}`;
}

function failureText(error: unknown): string {
	return error instanceof Error && // The API's message when SwitchBot does not take the token and secret.
		error.message === "SWITCHBOT_AUTH_FAILED"
		? "トークンかシークレットが違います"
		: "SwitchBot につなげませんでした";
}

/**
 * Links the user's SwitchBot account, so Claude can see and operate the
 * devices at home through Mine. Linking also points SwitchBot's webhook at
 * Mine, which is how device changes reach the log.
 */
export function SwitchBotSettings() {
	const size = useControlSize();
	const ids = { secret: useId(), token: useId() };
	const queryClient = useQueryClient();
	const connection = useQuery(trpc.home.connection.queryOptions());
	const [editing, setEditing] = useState(false);
	const [token, setToken] = useState("");
	const [secret, setSecret] = useState("");
	const refresh = () =>
		queryClient.invalidateQueries({ queryKey: trpc.home.pathKey() });

	const registerWebhook = useMutation(
		trpc.home.registerWebhook.mutationOptions({
			onError: () =>
				toast.error("機器の変化を受け取る設定ができませんでした", {
					description: "つなぎ直すともう一度試します",
				}),
			onSuccess: () => toast.success("SwitchBot とつなぎました"),
		})
	);
	const link = useMutation(
		trpc.home.link.mutationOptions({
			onError: (error) => toast.error(failureText(error)),
			onSettled: refresh,
			onSuccess: ({ webhookKey }) => {
				setEditing(false);
				setToken("");
				setSecret("");
				registerWebhook.mutate({ url: switchBotWebhookUrl(webhookKey) });
			},
		})
	);
	const unlink = useMutation(
		trpc.home.unlink.mutationOptions({ onSettled: refresh })
	);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		link.mutate({ secret: secret.trim(), token: token.trim() });
	};

	const linked = connection.data?.linked === true;
	const showForm = !linked || editing;
	return (
		<div className="flex flex-col gap-2">
			<p className="m-0 text-muted-foreground text-xs">
				{
					"SwitchBot アプリの「プロフィール」→「設定」→「開発者向けオプション」にあるトークンとシークレットを入れると、Claude が家の機器の状態を見たり操作したりできます。つなぐと、機器の変化を Mine に送るよう SwitchBot に設定します（SwitchBot の送り先は 1 つだけなので、ほかに設定していた場合は置き換わります）。"
				}
			</p>
			{linked && (
				<div className="flex items-center gap-3 rounded-lg border border-border bg-card py-1.5 pr-1.5 pl-3">
					<IconHome
						aria-hidden
						className="size-4 shrink-0 text-muted-foreground"
					/>
					<span className="min-w-0 flex-1 truncate text-sm">
						SwitchBot とつながっています
					</span>
					<ConfirmDeleteButton
						disabled={unlink.isPending}
						onConfirm={() => unlink.mutate()}
					/>
				</div>
			)}
			{showForm ? (
				<form className="flex flex-col gap-2" onSubmit={submit}>
					<Field htmlFor={ids.token} label="トークン">
						<Input
							autoComplete="off"
							id={ids.token}
							onChange={(event) => setToken(event.target.value)}
							size={size}
							type="password"
							value={token}
						/>
					</Field>
					<Field htmlFor={ids.secret} label="シークレット">
						<Input
							autoComplete="off"
							id={ids.secret}
							onChange={(event) => setSecret(event.target.value)}
							size={size}
							type="password"
							value={secret}
						/>
					</Field>
					<Button
						className="self-start"
						disabled={link.isPending || !(token.trim() && secret.trim())}
						type="submit"
						variant="secondary"
					>
						<IconPlugConnected aria-hidden />
						つなぐ
					</Button>
				</form>
			) : (
				<Button
					className="self-start"
					onClick={() => setEditing(true)}
					type="button"
					variant="secondary"
				>
					<IconPlugConnected aria-hidden />
					つなぎ直す
				</Button>
			)}
		</div>
	);
}
