/**
 * activity-worker.js — off-main-thread terminal activity detection
 *
 * Receives raw PTY data chunks from TerminalPane via postMessage, performs
 * ANSI stripping + regex pattern matching, and posts results back. Keeps the
 * main thread free for xterm.js rendering and user input.
 *
 * Message in:  { type: 'analyze', data: string }
 *              { type: 'reset' }
 * Message out: { type: 'result', activity: object|null, trust: object|null }
 */

let activityBuffer = '';
let autoTrustBuffer = '';

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
function stripAnsi(s) { return s.replace(ANSI_RE, ''); }

const TOOL_RE = /⏺\s*(Read|Write|Edit|Bash|Glob|Grep|Task|WebFetch|WebSearch)\(([^)]*)\)\s*$/m;
const PROMPT_PATTERNS = [
  /\(Y\/n\)/i, /\(y\/N\)/i, /trust this (folder|directory|project)/i,
  /allow .*(tool|access|permission)/i, /\bproceed\?/i,
  /\bapprove\b.*\?/i, /\bcontinue\?/i, /\baccept\b.*\?/i,
];
const DANGER_RE = /\b(delete|remove|credential|secret|password|key|token|destroy|format|drop|wipe|overwrite)\b/i;

function detectActivity(clean) {
  activityBuffer += clean;
  if (activityBuffer.length > 500) activityBuffer = activityBuffer.slice(-500);

  const toolMatch = activityBuffer.match(TOOL_RE);
  if (toolMatch) {
    const tool = toolMatch[1];
    const arg  = toolMatch[2].trim().replace(/^["']|["']$/g, '');
    const shortArg = arg.length > 40 ? '...' + arg.slice(-37) : arg;
    if (tool === 'Read')                         return { type: 'reading',    detail: shortArg };
    if (tool === 'Write' || tool === 'Edit')     return { type: 'writing',    detail: shortArg };
    if (tool === 'Bash')                         return { type: 'running',    detail: shortArg };
    if (tool === 'Glob'  || tool === 'Grep')     return { type: 'searching',  detail: shortArg };
    if (tool === 'Task')                         return { type: 'delegating', detail: 'Spawning subagent' };
    if (tool === 'WebFetch' || tool === 'WebSearch') return { type: 'searching', detail: 'Web search' };
  }
  if (/⏺/.test(clean)) return { type: 'thinking', detail: 'Generating response' };
  return null;
}

function analyzeAutoTrust(clean) {
  autoTrustBuffer += clean;
  if (autoTrustBuffer.length > 4096) autoTrustBuffer = autoTrustBuffer.slice(-4096);

  const tail = autoTrustBuffer.slice(-200);
  let matchText = null;
  for (const p of PROMPT_PATTERNS) {
    const m = tail.match(p);
    if (m) { matchText = m[0]; break; }
  }
  if (!matchText) return null;
  return { matched: true, isDangerous: DANGER_RE.test(tail), matchText };
}

self.onmessage = (e) => {
  const { type, data } = e.data;
  if (type === 'reset') {
    activityBuffer = '';
    autoTrustBuffer = '';
    return;
  }
  if (type === 'analyze') {
    const clean = stripAnsi(data);
    const activity = detectActivity(clean);
    const trust    = analyzeAutoTrust(clean);
    // Only post if there is something to report (avoids noisy empty messages)
    if (activity !== null || trust !== null) {
      self.postMessage({ type: 'result', activity, trust });
    }
  }
};
