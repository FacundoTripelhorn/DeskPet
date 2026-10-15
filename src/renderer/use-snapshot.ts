import { useEffect, useState } from "react";
import type { IpcResult, Snapshot } from "./types";

interface SnapshotSource {
  getSnapshot(): Promise<IpcResult>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
}

export function useSnapshot(api: SnapshotSource | undefined): Snapshot | null {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (!api) return undefined;
    let cancelled = false;
    void api.getSnapshot().then((result) => {
      if (!cancelled && result.ok && result.snapshot) setSnapshot(result.snapshot);
    });
    const stop = api.onSnapshot((next) => {
      if (!cancelled && next && typeof next === "object" && "phase" in next) setSnapshot(next);
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [api]);
  return snapshot;
}
