import { useEffect, useState } from "react";
import { subscribeSnapshot } from "./snapshot-subscription.mjs";
import type { IpcResult, Snapshot } from "./types";

interface SnapshotSource {
  getSnapshot(): Promise<IpcResult>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
}

/**
 * The controller snapshot for one page. The listener is registered before the initial request,
 * and an initial response never replaces a newer live snapshot (Issue #35); see
 * snapshot-subscription.mjs. Each effect run owns its own subscription, so StrictMode's second
 * setup and a remount never receive the first one's late response.
 */
export function useSnapshot(api: SnapshotSource | undefined): Snapshot | null {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    if (!api) return undefined;
    return subscribeSnapshot<Snapshot>(api, (next) => setSnapshot(next));
  }, [api]);
  return snapshot;
}
