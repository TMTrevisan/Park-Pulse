import { NextResponse } from "next/server";
import { trimHistory } from "@/lib/data-service";
import { isCronAuthorized } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
    if (!isCronAuthorized(request)) {
        return new Response("Unauthorized", { status: 401 });
    }

    try {
        const result = await trimHistory();
        return NextResponse.json({ success: true, result });
    } catch (error: any) {
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
}
