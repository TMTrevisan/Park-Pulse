import type { TimelinePoint } from '@/lib/types';
import { getHistory } from "@/lib/data-service";
import AnalyticsDashboard from "./AnalyticsDashboard";

export const dynamic = 'force-dynamic';

export default async function AnalyticsPage({ searchParams }: {
    searchParams: Promise<{ resort?: string | string[] }>;
}) {
    const query = await searchParams;
    const resort = query.resort === 'WDW' ? 'WDW' : 'DLR';
    const history = await getHistory(resort);

    const timelineData = history.map(snap => {
        const pointData: TimelinePoint = { time: snap.timestamp };

        snap.parks.forEach(park => {
            if (park.liveData) {
                park.liveData.forEach(ride => {
                    pointData[ride.id] = (typeof ride.queue?.STANDBY?.waitTime === 'number') 
                        ? ride.queue.STANDBY.waitTime 
                        : null;
                });
            }
        });

        return pointData;
    });

    // We also need a lightweight dictionary of ride dict for the multi-select UI
    const ridesMeta: Record<string, { name: string, parkId: string }> = {};
    const lastSnap = history[history.length - 1];
    
    if (lastSnap) {
        lastSnap.parks.forEach(park => {
            if (park.liveData) {
                park.liveData.forEach(r => {
                    ridesMeta[r.id] = { name: r.name, parkId: park.id };
                });
            }
        });
    }

    return (
        <div className="min-h-screen bg-zinc-50 dark:bg-black text-zinc-900 dark:text-zinc-100 selection:bg-purple-500/30">
            <AnalyticsDashboard key={resort} resort={resort} data={timelineData} ridesMeta={ridesMeta} />
        </div>
    );
}
