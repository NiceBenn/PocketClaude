/**
 * useOffline.ts - Network state monitor with offline queue replay.
 *
 * Combines @react-native-community/netinfo for client-side network detection
 * with the server store's connection status. When the device transitions from
 * offline to online AND the server is reachable, replays any queued mutations.
 *
 * This hook should be called once at the tab layout level alongside
 * useConnectionHealth. It is additive; it does not replace health polling
 * but extends it with client-side network awareness.
 */

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNetInfo } from '@react-native-community/netinfo';

import { useServerStore } from '@/stores/server-store';
import { replayQueue, getQueueLength } from '@/utils/offline';
import { showToast } from '@/hooks/useToast';

/**
 * Return type for the useOffline hook.
 * Provides network state and queue info to consuming components.
 */
interface UseOfflineResult {
  /** True when the device has no network connectivity */
  isOffline: boolean;
  /** Number of pending mutations in the offline queue */
  queueLength: number;
}

/**
 * useOffline - Monitors device network state and replays offline queue on reconnect.
 *
 * Reads NetInfo's isConnected and the server store's connectionStatus to determine
 * true offline state. When network returns AND the server connection is restored,
 * replays queued mutations and shows a toast with the sync result.
 *
 * Updates server store connectionStatus to 'disconnected' when NetInfo reports
 * no connectivity, but only if currently 'connected' (to avoid fighting health polling).
 *
 * @returns Object with isOffline boolean and current queueLength
 */
export function useOffline(): UseOfflineResult {
  const netInfo = useNetInfo();
  const connectionStatus = useServerStore((s) => s.connectionStatus);
  const setConnectionStatus = useServerStore((s) => s.setConnectionStatus);
  const server = useServerStore(s => s.getActiveServer());
  const queryClient = useQueryClient();
  const [queueLength, setQueueLength] = useState(0);
  const isNetworkDown = netInfo.isConnected === false;
  const isOffline = isNetworkDown || connectionStatus === 'disconnected';

  useEffect(() => {
    if (isNetworkDown && connectionStatus === 'connected') setConnectionStatus('disconnected');
    if (!server?.token) return;
    setQueueLength(getQueueLength(server));
    if (netInfo.isConnected !== true || connectionStatus !== 'connected') return;

    let cancelled = false;
    const current = () => {
      const active = useServerStore.getState().getActiveServer();
      return !cancelled && active?.id === server.id && active.token === server.token;
    };
    replayQueue(server, current).then(({ succeeded, failed }) => {
      if (!current()) return;
      setQueueLength(getQueueLength(server));
      if (succeeded) {
        queryClient.invalidateQueries();
        showToast(succeeded === 1 ? '1 queued action synced' : String(succeeded) + ' queued actions synced', 'success');
      }
      if (failed) showToast(String(failed) + ' queued actions failed to sync', 'warning');
    });
    return () => { cancelled = true; };
  }, [server, netInfo.isConnected, isNetworkDown, connectionStatus, setConnectionStatus, queryClient]);

  return { isOffline, queueLength };
}
