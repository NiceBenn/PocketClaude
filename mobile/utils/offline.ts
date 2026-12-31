/**
 * offline.ts - Offline mutation queue with MMKV persistence.
 *
 * When the device is offline or the server is unreachable, mutation requests
 * (POST, PUT, DELETE, PATCH) are queued here instead of failing. On reconnect,
 * the queue replays each action via the API client's raw fetch.
 *
 * Queue is persisted to MMKV so it survives app restarts. Actions are dropped
 * after 3 failed replay attempts to prevent infinite retry loops.
 *
 * Pattern: Module-level singleton backed by MMKV storage instance.
 */

import { createMMKV } from 'react-native-mmkv';
import type { MMKV } from 'react-native-mmkv';

/** MMKV storage key for the persisted queue */
const QUEUE_KEY = 'offline_queue';

/** MMKV instance dedicated to offline queue persistence */
const storage: MMKV = createMMKV({ id: 'myrlin-offline' });

/** Maximum number of retry attempts before an action is dropped */
const MAX_RETRIES = 3;

/**
 * Represents a single queued mutation action.
 * Stored as JSON in MMKV and replayed when connectivity returns.
 */
export interface QueuedAction {
  /** Persist the paired server ID, never its token. */
  serverId: string;
  /** Unique identifier for this queued action */
  id: string;
  /** HTTP method (POST, PUT, DELETE, PATCH) */
  method: string;
  /** Full URL of the API endpoint */
  url: string;
  /** Optional JSON body for the request */
  body?: unknown;
  /** Timestamp when the action was queued (epoch ms) */
  timestamp: number;
  /** Number of replay attempts that have failed */
  retries: number;
}

/**
 * Generate a simple unique ID for queued actions.
 * Uses timestamp + random suffix for uniqueness without external deps.
 * @returns A unique string identifier
 */
function generateQueueId(): string {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Read the current queue from MMKV storage.
 * @returns Array of queued actions, empty array if none stored
 */
function readQueue(): QueuedAction[] {
  const raw = storage.getString(QUEUE_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as QueuedAction[];
  } catch {
    return [];
  }
}

/**
 * Write the queue to MMKV storage.
 * @param queue - Array of queued actions to persist
 */
function writeQueue(queue: QueuedAction[]): void {
  storage.set(QUEUE_KEY, JSON.stringify(queue));
}

/**
 * Add a mutation action to the offline queue.
 * The action is persisted immediately to MMKV so it survives app restarts.
 *
 * @param action - The mutation to queue (method, url, optional body)
 */
export function enqueueAction(
  action: Omit<QueuedAction, 'id' | 'timestamp' | 'retries'>
): void {
  const queue = readQueue();
  const entry: QueuedAction = {
    ...action,
    id: generateQueueId(),
    timestamp: Date.now(),
    retries: 0,
  };
  queue.push(entry);
  writeQueue(queue);
}

type Target = { id: string; url: string };
const inFlight = new Set<string>();

function matches(action: QueuedAction, server: Target): boolean {
  const base = server.url.replace(/\/+$/, '');
  return action.serverId === server.id && action.url.startsWith(base + '/api/');
}

export async function replayQueue(
  server: Target & { token: string },
  isCurrent: () => boolean = () => true
): Promise<{ succeeded: number; failed: number }> {
  let succeeded = 0;
  let failed = 0;
  if (!server.token || inFlight.has(server.id)) return { succeeded, failed };
  inFlight.add(server.id);
  try {
    const pending = readQueue().filter(action => matches(action, server));
    for (const action of pending) {
      if (!isCurrent()) break;
      const headers: Record<string, string> = { Authorization: 'Bearer ' + server.token };
      if (action.body !== undefined) headers['Content-Type'] = 'application/json';
      let ok = false;
      try {
        const response = await fetch(action.url, {
          method: action.method,
          headers,
          body: JSON.stringify(action.body),
        });
        ok = response.ok;
      } catch {
        // Retain interrupted actions for the next connection.
        failed++;
        break;
      }
      // Merge into the latest persisted queue, including actions added during fetch.
      const queue = readQueue();
      const index = queue.findIndex(entry => entry.id === action.id && matches(entry, server));
      if (index < 0) continue;
      if (ok) {
        queue.splice(index, 1);
        succeeded++;
      } else {
        failed++;
        if (++queue[index].retries >= MAX_RETRIES) queue.splice(index, 1);
      }
      writeQueue(queue);
    }
  } finally {
    inFlight.delete(server.id);
  }
  return { succeeded, failed };
}

export function getQueueLength(server: Target): number {
  return readQueue().filter(action => matches(action, server)).length;
}

export function clearQueue(server: Target): void {
  writeQueue(readQueue().filter(action => !matches(action, server)));
}
