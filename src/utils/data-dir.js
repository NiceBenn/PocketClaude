/*
 * File  : data-dir.js
 * v1.0  2026-08-10 00:52:34  Add: PocketClaude 数据目录与 Myrlin 旧目录迁移
 */

const os = require('os');
const fs = require('fs');
const path = require('path');

const DATA_DIR_NAME = '.pocketclaude';
const LEGACY_HOME_DATA_DIR_NAME = '.myrlin';

/**
 * Path to the legacy in-repo ./state/ directory. Tests historically pointed
 * CWM_DATA_DIR at this path and on 2026-05-11 it wiped the user's real
 * workspaces.json with 1019 pty-test-ws-* / codex-test-ws-* entries. The
 * guard below refuses to use that path unless explicitly opted in.
 */
const LEGACY_PROJECT_STATE_DIR = path.resolve(__dirname, '..', '..', 'state');

function copyMissingTree(source, target) {
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    let copied = 0;
    for (const entry of fs.readdirSync(source)) {
      copied += copyMissingTree(path.join(source, entry), path.join(target, entry));
    }
    return copied;
  }
  if (!stat.isFile() || fs.existsSync(target)) return 0;
  fs.copyFileSync(source, target);
  return 1;
}

function migrateFromMyrlin(dataDir) {
  const legacyDir = path.join(os.homedir(), LEGACY_HOME_DATA_DIR_NAME);
  if (legacyDir === dataDir || !fs.existsSync(legacyDir)) return;

  try {
    const copied = copyMissingTree(legacyDir, dataDir);
    if (copied > 0) {
      console.log(`[Migration] Copied ${copied} item(s) from ~/${LEGACY_HOME_DATA_DIR_NAME}/ to ~/${DATA_DIR_NAME}/`);
    }
  } catch (err) {
    console.warn(`[Migration] Could not copy legacy data from ~/${LEGACY_HOME_DATA_DIR_NAME}/: ${err.message}`);
  }
}

/** Resolve the canonical data directory, creating it if needed. */
function getDataDir() {
  if (process.env.CWM_DATA_DIR) {
    const custom = path.resolve(process.env.CWM_DATA_DIR);

    // Defense in depth on top of test/_test-data-dir.js. Any process pointing
    // CWM_DATA_DIR at the in-repo ./state/ is either a misconfigured test
    // or a developer running on the legacy layout. Refuse the production
    // dir by default; require an explicit opt-in to override.
    if (custom === LEGACY_PROJECT_STATE_DIR && process.env.CWM_TEST_ALLOW_PROD_DIR !== '1') {
      throw new Error(
        '[data-dir] Refusing to use CWM_DATA_DIR=' + custom + ' because that path is the in-repo ' +
        'legacy ./state/ directory which contains production data. If you really mean this, set ' +
        'CWM_TEST_ALLOW_PROD_DIR=1. Otherwise point CWM_DATA_DIR at a tmpdir (tests should use ' +
        'test/_test-data-dir.js).'
      );
    }

    if (!fs.existsSync(custom)) {
      fs.mkdirSync(custom, { recursive: true });
    }
    return custom;
  }

  const dir = path.join(os.homedir(), DATA_DIR_NAME);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  migrateFromMyrlin(dir);
  return dir;
}

/**
 * Migrate state files from the old project-local ./state/ directory.
 * Only runs once: skips if the target already has a valid workspaces.json.
 *
 * Skipped entirely if CWM_DATA_DIR is set. Any explicit data-dir override
 * should get a clean directory, not silently inherit production data.
 *
 * @param {string} legacyDir - The old state directory (project-local ./state/)
 */
function migrateFromLegacy(legacyDir) {
  if (process.env.CWM_DATA_DIR) return;
  const dataDir = getDataDir();
  const targetState = path.join(dataDir, 'workspaces.json');

  if (fs.existsSync(targetState)) {
    try {
      const raw = fs.readFileSync(targetState, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.workspaces) return;
    } catch (_) {
      // Target exists but is invalid; try migrating over it.
    }
  }

  if (!legacyDir || !fs.existsSync(legacyDir)) return;

  const filesToMigrate = ['workspaces.json', 'workspaces.backup.json', 'layout.json', 'config.json'];

  for (const file of filesToMigrate) {
    const src = path.join(legacyDir, file);
    const dest = path.join(dataDir, file);
    if (!fs.existsSync(src)) continue;
    try {
      const buf = fs.readFileSync(src);
      if (buf.some(b => b !== 0)) {
        fs.copyFileSync(src, dest);
        console.log(`[Migration] Copied ${file} to ~/${DATA_DIR_NAME}/`);
      }
    } catch (_) {
      // Skip files that cannot be read.
    }
  }

  const legacyDocs = path.join(legacyDir, 'docs');
  const targetDocs = path.join(dataDir, 'docs');
  if (fs.existsSync(legacyDocs)) {
    if (!fs.existsSync(targetDocs)) fs.mkdirSync(targetDocs, { recursive: true });
    try {
      for (const file of fs.readdirSync(legacyDocs)) {
        const src = path.join(legacyDocs, file);
        const dest = path.join(targetDocs, file);
        if (!fs.existsSync(dest)) {
          fs.copyFileSync(src, dest);
          console.log(`[Migration] Copied docs/${file} to ~/${DATA_DIR_NAME}/docs/`);
        }
      }
    } catch (_) {}
  }

  const legacyBackups = path.join(legacyDir, 'backups');
  const targetBackups = path.join(dataDir, 'backups');
  if (fs.existsSync(legacyBackups)) {
    if (!fs.existsSync(targetBackups)) fs.mkdirSync(targetBackups, { recursive: true });
    try {
      for (const file of fs.readdirSync(legacyBackups)) {
        const src = path.join(legacyBackups, file);
        const dest = path.join(targetBackups, file);
        if (!fs.existsSync(dest)) {
          const buf = fs.readFileSync(src);
          if (buf.some(b => b !== 0)) fs.copyFileSync(src, dest);
        }
      }
    } catch (_) {}
  }
}

module.exports = { getDataDir, migrateFromLegacy };
