/**
 * Workspace Manager - High-level workspace operations
 * Wraps store methods with business logic for creating, switching,
 * deleting workspaces, and managing their sessions.
 */

const { getStore } = require('../state/store');
const { stopSession } = require('./session-manager');

/**
 * Create a new workspace with the given name and options.
 * @param {string} name - Workspace name
 * @param {{ description?: string, color?: string }} [opts={}] - Optional settings
 * @returns {object} The created workspace
 */
function createWorkspace(name, opts = {}) {
  const store = getStore();

  if (!name || typeof name !== 'string' || name.trim().length === 0) {
    throw new Error('Workspace name is required');
  }

  const workspace = store.createWorkspace({
    name: name.trim(),
    description: opts.description || '',
    color: opts.color || 'cyan',
  });

  store.addSessionLog && undefined; // noop - workspaces don't have logs
  return workspace;
}

/**
 * Switch to a different workspace by ID.
 * @param {string} id - Workspace ID to activate
 * @returns {boolean} True if switch succeeded
 */
function switchWorkspace(id) {
  const store = getStore();
  const workspace = store.getWorkspace(id);

  if (!workspace) {
    throw new Error(`Workspace ${id} not found`);
  }

  return store.setActiveWorkspace(id);
}

// Capture terminal identities so a stale confirmation cannot close a new session.
function deletionPreview(id, ptyManager) {
  const running = [];
  const identities = [];
  const sessions = getStore().getWorkspaceSessions(id);
  for (const session of sessions) {
    const live = ptyManager?.getSession(session.id);
    if (!live?.alive && session.status !== 'running' && !session.pid) continue;
    running.push(session.name || session.id);
    identities.push([session.id, live?.pid || session.pid, live?.createdAt]);
  }
  return {
    running, sessions: sessions.length,
    confirmation: running.length ? JSON.stringify(identities) : null,
  };
}

function deleteWorkspace(id, confirmation, ptyManager) {
  const store = getStore();
  if (!store.getWorkspace(id)) return false;
  const preview = deletionPreview(id, ptyManager);
  if (preview.confirmation && preview.confirmation !== confirmation) {
    throw Object.assign(new Error('Running terminals changed. Confirm project deletion again.'), { status: 409 });
  }
  return store.deleteWorkspace(id, () => {
    for (const session of store.getWorkspaceSessions(id)) {
      const live = ptyManager?.getSession(session.id);
      if (live?.alive) {
        if (!ptyManager.killSession(session.id, 'Project deleted')) throw new Error('Failed to close ' + session.name);
      } else if (session.status === 'running' || session.pid) {
        const stopped = stopSession(session.id);
        if (!stopped.success) throw new Error(stopped.error);
      }
    }
  });
}

/**
 * Add a new session to a workspace.
 * @param {string} workspaceId - Target workspace ID
 * @param {{ name: string, workingDir?: string, topic?: string, command?: string }} sessionOpts - Session options
 * @returns {object|null} The created session, or null if workspace doesn't exist
 */
function addSessionToWorkspace(workspaceId, sessionOpts) {
  const store = getStore();
  const workspace = store.getWorkspace(workspaceId);

  if (!workspace) {
    throw new Error(`Workspace ${workspaceId} not found`);
  }

  if (!sessionOpts || !sessionOpts.name) {
    throw new Error('Session name is required');
  }

  return store.createSession({
    name: sessionOpts.name,
    workspaceId,
    workingDir: sessionOpts.workingDir || '',
    topic: sessionOpts.topic || '',
    command: sessionOpts.command || 'claude', // gsd:provider-literal-allowed (v1.1 back-compat default; refactor deferred to Phase 15+)
  });
}

/**
 * Get statistics for a workspace's sessions.
 * @param {string} id - Workspace ID
 * @returns {{ total: number, running: number, stopped: number, errors: number }}
 */
function getWorkspaceStats(id) {
  const store = getStore();
  const workspace = store.getWorkspace(id);

  if (!workspace) {
    throw new Error(`Workspace ${id} not found`);
  }

  const sessions = store.getWorkspaceSessions(id);

  const stats = {
    total: sessions.length,
    running: 0,
    stopped: 0,
    errors: 0,
  };

  for (const session of sessions) {
    switch (session.status) {
      case 'running':
        stats.running++;
        break;
      case 'error':
        stats.errors++;
        break;
      case 'stopped':
      case 'idle':
      default:
        stats.stopped++;
        break;
    }
  }

  return stats;
}

module.exports = {
  createWorkspace,
  switchWorkspace,
  deleteWorkspace,
  deletionPreview,
  addSessionToWorkspace,
  getWorkspaceStats,
};
