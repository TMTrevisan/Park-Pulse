import { NextResponse } from "next/server";
import { trimHistory } from "@/lib/data-service";
import { isCronAuthorized } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    if (!isCronAuthorized(request)) {
        return new Response("Unauthorized", { status: 401 });
    }

    try {
        const [DLR, WDW] = await Promise.all([trimHistory('DLR'), trimHistory('WDW')]);
        return NextResponse.json({ success: true, DLR, WDW });
    } catch (error: unknown) {
        return NextResponse.json({ success: false, error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
}
