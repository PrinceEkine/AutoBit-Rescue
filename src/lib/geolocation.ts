import { useEffect, useRef, useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';

export interface LivePosition {
  latitude: number;
  longitude: number;
  accuracy: number;
  heading: number | null;
  speed: number | null;
  timestamp: number;
}

// Continuously tracks the device's real GPS position via watchPosition (not a one-shot read).
export function useLiveLocation(active: boolean) {
  const [position, setPosition] = useState<LivePosition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const watchIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active) return;
    if (!('geolocation' in navigator)) {
      setError('Geolocation is not supported on this device.');
      return;
    }

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        setPosition({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          heading: pos.coords.heading,
          speed: pos.coords.speed,
          timestamp: pos.timestamp
        });
        setError(null);
      },
      (err) => setError(err.message),
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );

    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [active]);

  return { position, error };
}

// Haversine great-circle distance in kilometers.
export function distanceKm(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
  const R = 6371;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function formatDistance(km: number) {
  if (km < 1) return `${Math.round(km * 1000)}m`;
  return `${km.toFixed(1)}km`;
}

const MIN_MOVE_METERS = 15;
const MIN_WRITE_INTERVAL_MS = 8000;

// Streams a mechanic's real device GPS into their Firestore doc so customers/admins
// see the pin actually move, throttled so we don't hammer Firestore on every GPS tick.
export function useLiveLocationBroadcast(mechanicUid: string | undefined, active: boolean) {
  const { position, error } = useLiveLocation(active && !!mechanicUid);
  const lastWriteRef = useRef<{ pos: LivePosition; time: number } | null>(null);
  const wasActiveRef = useRef(false);

  useEffect(() => {
    if (!active || !mechanicUid || !position) return;
    const now = Date.now();
    const last = lastWriteRef.current;
    const movedEnough = !last || distanceKm(last.pos, position) * 1000 > MIN_MOVE_METERS;
    const timeEnough = !last || now - last.time > MIN_WRITE_INTERVAL_MS;
    if (!movedEnough && !timeEnough) return;

    lastWriteRef.current = { pos: position, time: now };
    updateDoc(doc(db, 'mechanics', mechanicUid), {
      location: {
        latitude: position.latitude,
        longitude: position.longitude,
        accuracy: position.accuracy,
        heading: position.heading,
        speed: position.speed
      },
      isLive: true,
      lastLocationUpdate: new Date().toISOString()
    }).catch((err) => console.error('Failed to broadcast mechanic location', err));
  }, [position, active, mechanicUid]);

  useEffect(() => {
    if (!mechanicUid) return;
    if (active) {
      wasActiveRef.current = true;
      return;
    }
    if (wasActiveRef.current) {
      wasActiveRef.current = false;
      updateDoc(doc(db, 'mechanics', mechanicUid), { isLive: false }).catch(() => {});
    }
  }, [active, mechanicUid]);

  return { position, error };
}
