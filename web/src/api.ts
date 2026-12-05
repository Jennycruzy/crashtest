import { useEffect, useState } from 'react';

export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `request failed (${r.status})`);
  return j as T;
}

/** Loads JSON and refreshes it every `everyMs` (0 = once). Keeps the last good value while refreshing. */
export function useApi<T = any>(path: string | null, everyMs = 0): { data: T | null; error: string | null; loading: boolean } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!path) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const v = await api<T>(path);
        if (live) {
          setData(v);
          setError(null);
        }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (live) setLoading(false);
        if (live && everyMs > 0) timer = setTimeout(load, everyMs);
      }
    };
    setLoading(true);
    void load();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [path, everyMs]);
  return { data, error, loading };
}
