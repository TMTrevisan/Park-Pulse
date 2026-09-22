import { NextResponse } from "next/server";
import { fetchAndSaveSnapshot } from "@/lib/data-service";
import { logger } from "@/lib/logger";
import { isCronAuthorized } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    if (!isCronAuthorized(request)) {
        logger.warn('cron:save', 'Unauthorized cron execution attempt', {
            method: request.method,
            pathname: new URL(request.url).pathname,
        });
        return new Response("Unauthorized", { status: 401 });
    }

    try {
        const resultDLR = await fetchAndSaveSnapshot('DLR');
        const resultWDW = await fetchAndSaveSnapshot('WDW');
        return NextResponse.json({ success: true, DLR: resultDLR, WDW: resultWDW });
    } catch (error: any) {
        logger.error('cron:save', 'Cron execution failed', error);
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
}
