import { NextResponse } from 'next/server';
import { getCrowdCalendarDays } from '@/lib/data-service';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const resort = searchParams.get('resort') ?? 'DLR';
        if (resort !== 'DLR' && resort !== 'WDW') {
            return NextResponse.json({ error: 'Invalid resort. Expected DLR or WDW.' }, { status: 400 });
        }

        const days = await getCrowdCalendarDays(resort);
        return NextResponse.json({ resort, days });
    } catch (error: unknown) {
        logger.error('api:crowd-calendar', 'Failed to fetch crowd calendar', error);
        return NextResponse.json({
            error: 'Failed to fetch crowd calendar',
            details: error instanceof Error ? error.message : String(error),
        }, { status: 500 });
    }
}
