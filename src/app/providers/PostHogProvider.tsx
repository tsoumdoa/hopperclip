import { useEffect } from "react";
import { schedulePostHogInit } from "@/app/lib/posthog-client";

export function PostHogProvider({ children }: { children: React.ReactNode }) {
	useEffect(() => schedulePostHogInit(), []);

	return <>{children}</>;
}
