import { NextResponse } from 'next/server';
import { getWaitTimes } from '@/lib/data-service';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const includeHistory = searchParams.get('history') !== 'false';
        const resort = searchParams.get('resort') ?? 'DLR';
        if (resort !== 'DLR' && resort !== 'WDW') {
            return NextResponse.json({ error: 'Invalid resort. Expected DLR or WDW.' }, { status: 400 });
        }
        
        const data = await getWaitTimes(includeHistory, resort);
        return NextResponse.json(data);
    } catch (error: unknown) {
        logger.error("api:wait-times", "Failed to fetch dashboard wait times", error);
        return NextResponse.json({ error: 'Failed to fetch wait times', details: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
}
