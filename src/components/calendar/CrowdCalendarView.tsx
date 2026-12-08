"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { addMonths, eachDayOfInterval, endOfMonth, format, getDay, parseISO, startOfMonth } from "date-fns";
import { crowdMetricsForDay } from "@/lib/crowd-utils";
import { getParkLocalDayKey } from "@/lib/parks";
import type { ResortId } from "@/lib/parks";
import { cn } from "@/lib/utils";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";

const resorts = ['DLR', 'WDW'] as const;
const subscribeToToday = () => () => {};
const getServerToday = () => null;

export function CrowdCalendarView() {
    const [displayedMonth, setDisplayedMonth] = useState<Date | null>(null);
    const [resort, setResort] = useState<ResortId>('DLR');
    const [fetchedDays, setFetchedDays] = useState<Parameters<typeof crowdMetricsForDay>[0][]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // Resolve today in the browser so a prerendered page does not use the build date.
    const today = useSyncExternalStore(subscribeToToday, () => getParkLocalDayKey(Date.now(), resort), getServerToday);
    const month = displayedMonth ?? (today ? startOfMonth(parseISO(today)) : null);

    useEffect(() => {
        const controller = new AbortController();

        async function loadCrowdDays() {
            try {
                const response = await fetch(`/api/crowd-calendar?resort=${resort}`, { signal: controller.signal });
                if (!response.ok) throw new Error('Crowd calendar request failed');
                const { days } = await response.json();
                if (!controller.signal.aborted) setFetchedDays(days);
            } catch {
                if (!controller.signal.aborted) setError('Could not load measured crowd data.');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }

        void loadCrowdDays();
        return () => controller.abort();
    }, [resort]);

    const metricsByDate = useMemo(() => new Map(
        fetchedDays.map(day => [day.date, crowdMetricsForDay(day)]),
    ), [fetchedDays]);

    const days = month ? eachDayOfInterval({ start: month, end: endOfMonth(month) }) : [];
    const padding = month ? getDay(month) : 0;

    function selectResort(nextResort: ResortId) {
        if (resort === nextResort) return;
        setLoading(true);
        setError(null);
        setResort(nextResort);
    }

    return (
        <div className="w-full max-w-7xl mx-auto p-4 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center mb-3 gap-4 bg-white/50 dark:bg-zinc-900/50 p-6 rounded-3xl border border-white/20 dark:border-white/5 backdrop-blur-xl">
                <div className="flex items-center gap-3">
                    <div className="p-3 bg-blue-500/10 text-blue-600 dark:text-blue-400 rounded-xl">
                        <Calendar className="w-6 h-6" aria-hidden="true" />
                    </div>
                    <div>
                        <h2 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white" aria-live="polite">
                            {month ? format(month, 'MMMM yyyy') : 'Crowd Calendar'}
                        </h2>
                        <p className="text-sm text-gray-500 dark:text-gray-400">
                            Measured from wait times Park Pulse actually recorded
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap gap-3">
                    <div className="flex gap-2 p-1 bg-gray-100 dark:bg-zinc-800 rounded-lg" role="group" aria-label="Resort">
                        {resorts.map(option => (
                            <button
                                key={option}
                                type="button"
                                aria-pressed={resort === option}
                                onClick={() => selectResort(option)}
                                className={cn(
                                    "px-3 py-2 rounded-md text-sm font-medium transition-colors hover:bg-white dark:hover:bg-zinc-700",
                                    resort === option && "bg-white dark:bg-zinc-700 shadow-sm",
                                )}
                            >
                                {option}
                            </button>
                        ))}
                    </div>
                    {month && (
                        <div className="flex gap-2 p-1 bg-gray-100 dark:bg-zinc-800 rounded-lg" role="group" aria-label="Month navigation">
                            <button
                                type="button"
                                aria-label="Previous month"
                                className="p-2 rounded-md hover:bg-white dark:hover:bg-zinc-700 transition-colors"
                                onClick={() => setDisplayedMonth(addMonths(month, -1))}
                            >
                                <ChevronLeft className="w-5 h-5" aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                aria-label="Next month"
                                className="p-2 rounded-md hover:bg-white dark:hover:bg-zinc-700 transition-colors"
                                onClick={() => setDisplayedMonth(addMonths(month, 1))}
                            >
                                <ChevronRight className="w-5 h-5" aria-hidden="true" />
                            </button>
                        </div>
                    )}
                </div>
            </div>

            <p className="mb-6 px-1 text-sm text-gray-600 dark:text-gray-400">
                Days with no recorded data are blank. Park Pulse only knows the days it measured, and history builds up day by day.
            </p>

            {loading ? (
                <p role="status" className="text-sm text-gray-600 dark:text-gray-400">Loading measured crowd data…</p>
            ) : error ? (
                <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p>
            ) : (
                <div className="bg-white dark:bg-[#121418] rounded-[2rem] border border-gray-200 dark:border-white/5 shadow-xl overflow-x-auto" role="region" aria-label="Crowd calendar" tabIndex={0}>
                    <div className="min-w-[36rem]">
                        <div className="grid grid-cols-7 border-b border-gray-200 dark:border-white/5 bg-gray-50 dark:bg-zinc-900/50">
                            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
                                <div key={day} className="py-4 text-center text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                                    {day}
                                </div>
                            ))}
                        </div>

                        <div className="grid grid-cols-7 auto-rows-fr">
                            {Array.from({ length: padding }, (_, index) => (
                                <div key={index} className="min-h-[120px] border-r border-b border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-zinc-900/20" />
                            ))}

                            {days.map((day, index) => {
                                const date = format(day, 'yyyy-MM-dd');
                                const metrics = metricsByDate.get(date);
                                const isToday = date === today;

                                return (
                                    <div
                                        key={date}
                                        className={cn(
                                            "min-h-[140px] p-3 flex flex-col gap-2 border-b border-r border-gray-100 dark:border-white/5 transition-colors",
                                            (index + padding) % 7 === 6 && "border-r-0",
                                            isToday ? "bg-blue-50/30 dark:bg-blue-900/10" : "hover:bg-gray-50 dark:hover:bg-zinc-900/30",
                                        )}
                                    >
                                        <div className="flex flex-col gap-1 items-start xl:flex-row xl:justify-between">
                                            <time dateTime={date} aria-current={isToday ? 'date' : undefined} className={cn(
                                                "text-sm font-medium w-7 h-7 flex items-center justify-center rounded-full",
                                                isToday ? "bg-blue-600 text-white" : "text-gray-700 dark:text-gray-300",
                                            )}>
                                                {format(day, 'd')}
                                            </time>
                                            {metrics && (
                                                <span className={cn("text-xs font-bold px-2 py-0.5 rounded-full border", metrics.colorClass)}>
                                                    {metrics.severity}
                                                </span>
                                            )}
                                        </div>

                                        {metrics && (
                                            <div className="mt-auto space-y-2 text-xs text-gray-600 dark:text-gray-400">
                                                <p>Avg {metrics.avgWait} min</p>
                                                <p>Peak {metrics.peakAvg} min</p>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
