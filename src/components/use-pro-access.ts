"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadProStatus, type ProStatus } from "@/lib/pro";

export function useProAccess() {
  const [status, setStatus] = useState<ProStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setError(false);
    try {
      const result = await loadProStatus();
      if (current === request.current) setStatus(result);
    } catch {
      if (current === request.current) { setStatus(null); setError(true); }
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { request.current++; window.removeEventListener("focus", refresh); };
  }, [refresh]);

  return { status, loading, error, refresh };
}
