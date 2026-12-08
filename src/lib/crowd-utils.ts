export type CrowdSeverity = 'Low' | 'Moderate' | 'Heavy' | 'Insane';

interface CrowdDay {
    date: string;
    avgWait: number;
    peakAvg: number;
    samples: number;
}

export interface CrowdDayMetrics extends CrowdDay {
    severity: CrowdSeverity;
    score: number;
    colorClass: string;
}

const colorClasses: Record<CrowdSeverity, string> = {
    Low: 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border-emerald-500/30',
    Moderate: 'bg-amber-500/20 text-amber-600 dark:text-amber-500 border-amber-500/30',
    Heavy: 'bg-orange-500/20 text-orange-600 dark:text-orange-400 border-orange-500/30',
    Insane: 'bg-rose-500/20 text-rose-600 dark:text-rose-400 border-rose-500/30',
};

export function crowdMetricsForDay(day: CrowdDay): CrowdDayMetrics {
    const { avgWait } = day;
    let severity: CrowdSeverity = 'Low';
    if (avgWait >= 50) severity = 'Insane';
    else if (avgWait >= 35) severity = 'Heavy';
    else if (avgWait >= 20) severity = 'Moderate';

    return {
        ...day,
        severity,
        score: Math.min(100, Math.round(avgWait * 2)),
        colorClass: colorClasses[severity],
    };
}
