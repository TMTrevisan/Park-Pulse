"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Ride } from "@/lib/types";

export interface Alert {
    rideId: string;
    threshold: number; // Notification trigger if waitTime <= threshold
    rideName: string;
}

// Minimum time between repeat notifications for the same ride.
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;

export function useAlerts() {
    const [alerts, setAlerts] = useState<Alert[]>([]);
    const [permission, setPermission] = useState<NotificationPermission>("default");

    // Load alerts from storage on mount
    useEffect(() => {
        const stored = localStorage.getItem("disney-alerts");
        if (stored) {
            try {
                // eslint-disable-next-line react-hooks/set-state-in-effect -- Read localStorage after mount to avoid a hydration mismatch.
                setAlerts(JSON.parse(stored));
            } catch (e) {
                console.error("Failed to parse alerts", e);
            }
        }

        if ("Notification" in window) {
            setPermission(Notification.permission);
        }
    }, []);

    const requestPermission = useCallback(async () => {
        if (!("Notification" in window)) {
            console.warn("This browser does not support desktop notifications");
            return;
        }
        const result = await Notification.requestPermission();
        setPermission(result);
        return result;
    }, []);

    const addAlert = useCallback((rideId: string, rideName: string, threshold: number) => {
        setAlerts(prev => {
            const exists = prev.find(a => a.rideId === rideId);
            if (exists) {
                // Update existing
                const updated = prev.map(a => a.rideId === rideId ? { rideId, rideName, threshold } : a);
                localStorage.setItem("disney-alerts", JSON.stringify(updated));
                return updated;
            }
            // Add new
            const updated = [...prev, { rideId, rideName, threshold }];
            localStorage.setItem("disney-alerts", JSON.stringify(updated));
            return updated;
        });

        if (permission === 'default') {
            requestPermission();
        }
    }, [permission, requestPermission]);

    const removeAlert = useCallback((rideId: string) => {
        setAlerts(prev => {
            const updated = prev.filter(a => a.rideId !== rideId);
            localStorage.setItem("disney-alerts", JSON.stringify(updated));
            return updated;
        });
    }, []);

    // Tracks the last observed wait per ride plus the last notification time,
    // so we only notify on a downward threshold crossing (with cooldown)
    // instead of on every poll while the wait stays below the threshold.
    const lastSeenRef = useRef<Record<string, { wait: number | null; lastNotified: number }>>({});

    const checkAlerts = useCallback((rides: Ride[]) => {
        if (permission !== "granted") return;

        const now = Date.now();
        rides.forEach(ride => {
            const alertSetting = alerts.find(a => a.rideId === ride.id);
            const waitTime = ride.queue?.STANDBY?.waitTime ?? null;

            const prev = lastSeenRef.current[ride.id];
            lastSeenRef.current[ride.id] = { wait: waitTime, lastNotified: prev?.lastNotified ?? 0 };

            if (!alertSetting) return;
            if (waitTime === null || waitTime > alertSetting.threshold) return;

            // Notify on first sighting below threshold, or when the wait
            // crosses back down through the threshold after the cooldown.
            const crossedDown = prev?.wait === undefined || prev.wait === null || prev.wait > alertSetting.threshold;
            const cooledDown = now - (prev?.lastNotified ?? 0) >= ALERT_COOLDOWN_MS;
            if (crossedDown && cooledDown) {
                lastSeenRef.current[ride.id].lastNotified = now;
                new Notification(`Wait Time Alert: ${ride.name}`, {
                    body: `${ride.name} is now ${waitTime} minutes! (Target: ${alertSetting.threshold}m)`,
                    icon: '/icon.png' // Optional
                });
            }
        });
    }, [alerts, permission]);

    return {
        alerts,
        addAlert,
        removeAlert,
        checkAlerts,
        permission,
        requestPermission
    };
}
