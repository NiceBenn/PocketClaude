'use strict';

const fs = require('fs');
const path = require('path');
const { createHash, randomUUID } = require('node:crypto');

const MAX_BYTES = 5 * 1024 * 1024;
const saving = new Set();

function conflict() {
  return Object.assign(new Error('File or project directory changed. Copy your edits, then reopen the file.'), { status: 409 });
}

function tooLarge() {
  return Object.assign(new Error('File exceeds the 5 MiB editor limit.'), { status: 413 });
}

// Include the resolved path so identical files in different worktrees are distinct.
function versionOf(target, bytes) {
  return createHash('sha256').update(target).update('\0').update(bytes).digest('hex');
}

async function resolveFile(root, file) {
  const realRoot = await fs.promises.realpath(root);
  const target = validatePath(realRoot, file);
  if (await fs.promises.realpath(target) !== target) throw conflict();
  return target;
}

/**
 * Map of file extensions to CodeMirror language names.
 */
const EXT_TO_LANG = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  jsx: 'javascript',
  json: 'json',
  html: 'html', htm: 'html',
  css: 'css', scss: 'css', less: 'css',
  md: 'markdown', markdown: 'markdown',
  py: 'python',
  sh: 'shell', bash: 'shell',
  yaml: 'yaml', yml: 'yaml',
  toml: 'toml',
  rs: 'rust',
  go: 'go',
  java: 'java',
  rb: 'ruby',
  php: 'php',
  sql: 'sql',
  xml: 'xml',
  txt: 'text',
};

/**
 * Directory names to skip when building the file tree.
 * Prevents traversal into version control internals and build artifacts.
 */
const SKIP_DIRS = new Set([
  '.git', 'node_modules', '.DS_Store', '__pycache__',
  '.next', 'dist', 'build', '.cache',
]);

/**
 * Validate that the resolved target path stays within root.
 * Throws if path traversal is detected.
 *
 * @param {string} root - Absolute workspace root path
 * @param {string} relPath - Relative path from client
 * @returns {string} Resolved absolute path
 */
function validatePath(root, relPath) {
  if (!root || typeof root !== 'string') throw new Error('root is required');
  const resolved = path.resolve(root, relPath || '');
  if (!resolved.startsWith(path.resolve(root) + path.sep) && resolved !== path.resolve(root)) {
    throw new Error('Path traversal detected');
  }
  return resolved;
}

/**
 * GET /api/files/tree
 * Returns directory entries (dirs and files) for a given subpath within the
 * workspace root. Skips .git, node_modules, and other build artifacts.
 *
 * @param {string} workingDir - Workspace root directory
 * @param {string} [subpath=''] - Relative subpath to list
 * @returns {Promise<{path: string, entries: Array}>}
 */
async function getTree(workingDir, subpath = '') {
  const root = path.resolve(workingDir);
  const target = validatePath(root, subpath);

  const entries = await fs.promises.readdir(target, { withFileTypes: true });
  const result = [];

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    // Skip hidden files/dirs (dot-files) at root level
    if (subpath === '' && entry.name.startsWith('.')) continue;
    const relPath = subpath ? path.join(subpath, entry.name) : entry.name;
    if (entry.isDirectory()) {
      result.push({ name: entry.name, path: relPath, type: 'dir' });
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).slice(1).toLowerCase();
      result.push({ name: entry.name, path: relPath, type: 'file', ext });
    }
  }

  // Sort: directories first, then files, each group sorted alphabetically
  result.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { path: subpath || '/', entries: result };
}

async function getContent(workingDir, file) {
  const target = await resolveFile(workingDir, file);
  const stat = await fs.promises.stat(target);
  if (stat.size > MAX_BYTES) throw tooLarge();
  const bytes = await fs.promises.readFile(target);
  if (bytes.length > MAX_BYTES) throw tooLarge();
  const ext = path.extname(file).slice(1).toLowerCase();
  return {
    content: bytes.toString('utf8'),
    language: EXT_TO_LANG[ext] || 'text',
    size: bytes.length,
    path: file,
    version: versionOf(target, bytes),
  };
}

async function saveContent(workingDir, file, content, version) {
  if (!version) throw conflict();
  if (Buffer.byteLength(content, 'utf8') > MAX_BYTES) throw tooLarge();

  let target;
  try {
    target = await resolveFile(workingDir, file);
  } catch (err) {
    if (err.code === 'ENOENT') throw conflict();
    throw err;
  }
  if (saving.has(target)) throw conflict();
  saving.add(target);
  const tmp = target + '.tmp.' + randomUUID();
  try {
    await fs.promises.writeFile(tmp, content, { flag: 'wx', mode: 0o600 });
    const stat = await fs.promises.stat(target);
    if (stat.size > MAX_BYTES) throw conflict();
    await fs.promises.chmod(tmp, stat.mode & 0o777);
    if (versionOf(target, await fs.promises.readFile(target)) !== version) throw conflict();
    await fs.promises.rename(tmp, target);
    return { ok: true, version: versionOf(target, content) };
  } finally {
    saving.delete(target);
    await fs.promises.rm(tmp, { force: true });
  }
}

module.exports = { getTree, getContent, saveContent };
