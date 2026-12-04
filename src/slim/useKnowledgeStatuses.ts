import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { captureStorageSession } from "../lib/account-storage";
import { createKnowledgeStatusApi, type KnowledgeStatusMap } from "./knowledge-status-api";

export function useKnowledgeStatuses() {
  const { request } = useAuth();
  const api = useMemo(() => createKnowledgeStatusApi(request), [request]);
  const [statuses, setStatuses] = useState<KnowledgeStatusMap>({});
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const current = captureStorageSession();
    let controller: AbortController | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const refresh = () => {
      if (disposed || !current()) return;
      controller?.abort();
      const requestController = new AbortController();
      controller = requestController;
      const active = () => !disposed && controller === requestController && !requestController.signal.aborted && current();
      setStatuses({}); setStatusLoading(true); setStatusError("");
      api.load(requestController.signal, current).then(value => {
        if (active()) setStatuses(value);
      }).catch(error => {
        if (active()) setStatusError(error instanceof Error ? error.message : "暂时没有读到学习状态，请重试。");
      }).finally(() => {
        if (active()) setStatusLoading(false);
      });
    };
    // A child may answer in another tab. Refresh on return, coalescing the
    // visibility and focus events without polling or allowing stale replies.
    const onReturn = () => {
      if (document.visibilityState !== "visible") return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refresh, 80);
    };
    refresh();
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      disposed = true; clearTimeout(refreshTimer); controller?.abort();
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [api, retry]);

  return { statuses, statusLoading, statusError, onReloadStatuses: () => setRetry(value => value + 1) };
}
