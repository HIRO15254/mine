import { IconHeartbeat, IconPlugConnected } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button/button";
import { Spinner } from "@/components/ui/spinner/spinner";
import { authClient } from "@/lib/auth-client";
import { trpc } from "@/lib/trpc";

/**
 * Signs in with Google again, asking for the Google Health permissions on
 * top of the calendar ones, and comes back to this page. False if it could
 * not start.
 */
export async function connectGoogleHealth(
	scopes: readonly string[]
): Promise<boolean> {
	const result = await authClient.signIn.social({
		callbackURL: window.location.href,
		errorCallbackURL: window.location.href,
		provider: "google",
		scopes: [...scopes],
	});
	return !result.error;
}

/**
 * Lets Claude read the user's Fitbit data (activity, heart, sleep) from
 * Google Health through the Google account they sign in with.
 */
export function GoogleHealthSettings() {
	const connection = useQuery(trpc.health.connection.queryOptions());
	const [isRedirecting, setIsRedirecting] = useState(false);
	const connected = connection.data?.connected === true;

	const connect = async () => {
		if (!connection.data) {
			return;
		}
		setIsRedirecting(true);
		if (!(await connectGoogleHealth(connection.data.scopes))) {
			setIsRedirecting(false);
			toast.error("Google Health とつなげませんでした");
		}
	};

	return (
		<div className="flex flex-col gap-2">
			<p className="m-0 text-muted-foreground text-xs">
				{
					"ログインしている Google アカウントの Google Health から、Fitbit の歩数・心拍・睡眠を Claude が読めるようにします。データは Google から都度読み、Mine には残しません。"
				}
			</p>
			{connected && (
				<div className="flex items-center gap-3 rounded-lg border border-border bg-card py-2 pr-1.5 pl-3">
					<IconHeartbeat
						aria-hidden
						className="size-4 shrink-0 text-muted-foreground"
					/>
					<span className="min-w-0 flex-1 truncate text-sm">
						Google Health とつながっています
					</span>
				</div>
			)}
			<Button
				className="self-start"
				disabled={isRedirecting || !connection.data}
				onClick={connect}
				type="button"
				variant="secondary"
			>
				{isRedirecting ? <Spinner /> : <IconPlugConnected aria-hidden />}
				{connected ? "つなぎ直す" : "Google Health とつなぐ"}
			</Button>
		</div>
	);
}
