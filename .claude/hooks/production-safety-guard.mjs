#!/usr/bin/env node
/**
 * Production-safety guard for Claude Code (PreToolUse on Bash).
 *
 * Defense in depth, not a replacement for application-level gates, Git hooks or
 * CI. It parses the command structurally (executable, subcommand, package
 * script resolution, URL host/path) rather than matching provider names alone.
 *
 * Blocked operation classes:
 *   - Apps Script code push / deployment / remote function execution (clasp).
 *   - Google API, Apps Script web-app, Sheets, Drive and Twilio API access.
 *   - Cloud CLIs that can modify production Google resources.
 *
 * Allowed: source inspection, documentation reads, mocked/local tests, lint,
 * fixture validation, security scanning and read-only clasp inspection.
 * The guard fails closed: malformed input, an invalid payload, a missing or empty
 * command, or an internal evaluation error blocks the command instead of allowing
 * it unevaluated. The repository rules and owner authorization remain the primary
 * control.
 */

import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const MAX_DEPTH = 4;

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const WRAPPERS = new Set([
  'sudo', 'env', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice',
  'ionice', 'stdbuf', 'timeout', 'xargs', 'watch',
]);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx']);
const NETWORK_TOOLS = new Set([
  'curl', 'wget', 'http', 'https', 'xh', 'aria2c', 'nc', 'ncat', 'socat',
  'telnet', 'openssl',
]);
const CLOUD_CLIS = new Set(['gcloud', 'gsutil', 'bq', 'firebase']);

const CLASP_BLOCKED = new Map([
  ['push', 'Apps Script code push'],
  ['deploy', 'Apps Script deployment'],
  ['create-deployment', 'Apps Script deployment creation'],
  ['update-deployment', 'Apps Script deployment update'],
  ['undeploy', 'Apps Script deployment removal'],
  ['delete-deployment', 'Apps Script deployment deletion'],
  ['run', 'remote Apps Script function execution'],
]);

// Global clasp options that consume the following token.
const CLASP_VALUE_FLAGS = new Set([
  '-P', '--project', '-A', '--auth', '-i', '--ignore', '-r', '--rootDir',
  '-f', '--file', '-p', '--parentId', '-t', '--title', '--type', '--description',
]);

const NPM_VALUE_FLAGS = new Set([
  '--prefix', '--registry', '--workspace', '-w', '--userconfig', '--cache',
  '--loglevel', '--scripts-prepend-node-path', '--location', '--include',
  '--omit', '--tag', '--otp', '--before',
]);

/** Split a shell command into simple-command token groups. */
function tokenize(command) {
  const segments = [];
  let tokens = [];
  let current = '';
  let quote = null;
  let hasToken = false;

  const pushToken = () => {
    if (hasToken) {
      tokens.push(current);
      current = '';
      hasToken = false;
    }
  };
  const pushSegment = () => {
    pushToken();
    if (tokens.length > 0) {segments.push(tokens);}
    tokens = [];
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];

    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        current += command[i + 1];
        i += 1;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      current += command[i + 1];
      i += 1;
      hasToken = true;
      continue;
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      pushSegment();
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n' || ch === '(' || ch === ')' || ch === '`') {
      pushSegment();
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    current += ch;
    hasToken = true;
  }
  pushSegment();
  return segments;
}

/** Strip environment assignments and command wrappers from a token list. */
function stripLeading(tokens) {
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      i += 1;
      continue;
    }
    const name = basename(token);
    if (!WRAPPERS.has(name)) {break;}
    i += 1;
    while (i < tokens.length && tokens[i].startsWith('-')) {
      const option = tokens[i];
      const needsValue = /^(-u|-g|-p|-C|-h|-a|-n|-s|-k|--user|--group|--host|--signal|--kill-after|--prompt|--close-from|--chdir|--unset|--max-args|--max-procs|--delimiter|--arg-file|--interval|--precise)$/.test(option);
      i += 1;
      if (needsValue && i < tokens.length) {i += 1;}
    }
    if (name === 'timeout' && i < tokens.length && /^\d+(?:\.\d+)?[smhd]?$/.test(tokens[i])) {
      i += 1;
    }
  }
  return tokens.slice(i);
}

function scriptsFromPackage() {
  try {
    const parsed = JSON.parse(readFileSync(resolve(PROJECT_DIR, 'package.json'), 'utf8'));
    return parsed && typeof parsed.scripts === 'object' && parsed.scripts ? parsed.scripts : {};
  } catch {
    return {};
  }
}

function findNpmSubcommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {return i + 1 < args.length ? i + 1 : -1;}
    if (!arg.startsWith('-')) {return i;}
    const flag = arg.split('=')[0];
    if (!arg.includes('=') && NPM_VALUE_FLAGS.has(flag) && i + 1 < args.length) {i += 1;}
  }
  return -1;
}

function findClaspSubcommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {return i + 1 < args.length ? i + 1 : -1;}
    if (!arg.startsWith('-')) {return i;}
    const flag = arg.split('=')[0];
    if (!arg.includes('=') && CLASP_VALUE_FLAGS.has(flag) && i + 1 < args.length) {i += 1;}
  }
  return -1;
}

function classifyClasp(args) {
  if (args.includes('--help') || args.includes('-h')) {return null;}
  const index = findClaspSubcommand(args);
  if (index < 0) {return null;}
  const subcommand = String(args[index]).toLowerCase();
  const reason = CLASP_BLOCKED.get(subcommand);
  return reason ? { reason, detail: `clasp ${subcommand}` } : null;
}

function blockedTarget(hostname, pathname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (host === 'www.twilio.com') {return null;} // Public documentation is safe.
  if (host === 'twilio.com' || host.endsWith('.twilio.com')) {return 'Twilio provider access';}
  if (host.endsWith('.googleapis.com')) {return 'Google API access';}
  if (host === 'script.google.com' || host.endsWith('.script.google.com')) {return 'Apps Script web-app execution';}
  if (host === 'script.googleusercontent.com') {return 'Apps Script execution';}
  if (host === 'docs.google.com' && String(pathname || '').includes('/spreadsheets')) {
    return 'Google Sheets workbook access';
  }
  if (host === 'drive.google.com') {return 'Google Drive access';}
  return null;
}

function checkUrl(value) {
  try {
    const url = new URL(value);
    const reason = blockedTarget(url.hostname, url.pathname);
    if (!reason) {return null;}
    return { reason, detail: `${url.protocol}//${url.hostname}${url.pathname}`.slice(0, 120) };
  } catch {
    return null;
  }
}

function checkHost(value) {
  const cleaned = String(value || '').replace(/^(?:tcp|ssl|openssl|udp):/i, '');
  const host = cleaned.split(/[:,]/)[0];
  const reason = blockedTarget(host, '');
  return reason ? { reason, detail: host } : null;
}

function analyzeNetwork(tool, args) {
  if (tool === 'openssl') {
    if (!args.includes('s_client')) {return null;}
    const index = args.indexOf('-connect');
    return index >= 0 && args[index + 1] ? checkHost(args[index + 1]) : null;
  }
  if (tool === 'nc' || tool === 'ncat' || tool === 'telnet') {
    const host = args.find((arg) => !arg.startsWith('-'));
    return host ? checkHost(host) : null;
  }
  if (tool === 'socat') {
    for (const arg of args) {
      const match = /^(?:tcp|ssl|openssl):([^:,]+)/i.exec(arg);
      if (match) {return checkHost(match[1]);}
    }
    return null;
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (/^https?:\/\//i.test(arg)) {
      const hit = checkUrl(arg);
      if (hit) {return hit;}
    } else if (arg === '--url' && args[i + 1]) {
      const hit = checkUrl(args[i + 1]);
      if (hit) {return hit;}
    } else if (arg.startsWith('--url=')) {
      const hit = checkUrl(arg.slice('--url='.length));
      if (hit) {return hit;}
    }
  }
  return null;
}

function analyzeInlineCode(code) {
  // Only inspect inline code that can actually execute a process or make a
  // request. Plain text that merely mentions a blocked operation stays usable.
  const executes = /(?:child_process|execSync|spawnSync|spawn\(|exec\(|subprocess|os\.system|Popen|shutil\.which|fetch\(|https?\.request|requests\.|urllib)/;
  if (!executes.test(code)) {return null;}

  if (/\bclasp\b/.test(code)) {
    for (const [subcommand, reason] of CLASP_BLOCKED) {
      if (new RegExp(`\\b${subcommand.replace(/-/g, '\\-')}\\b`).test(code)) {
        return { reason, detail: `inline clasp ${subcommand}` };
      }
    }
  }
  for (const match of code.matchAll(/https?:\/\/[^\s'"`)]+/gi)) {
    const hit = checkUrl(match[0]);
    if (hit) {return hit;}
  }
  return null;
}

function analyzePackageManager(tool, args, depth) {
  const index = findNpmSubcommand(args);
  if (index < 0) {return null;}
  const subcommand = args[index];
  const scripts = scriptsFromPackage();
  const scriptName = subcommand === 'run' || subcommand === 'run-script'
    ? args[index + 1]
    : (subcommand === 'test' || subcommand === 'start' || subcommand === 'stop' || subcommand === 'restart')
      ? subcommand
      : null;

  if (scriptName && typeof scripts[scriptName] === 'string') {
    const tail = args.slice(index + 2);
    const separator = tail.indexOf('--');
    const extra = separator >= 0 ? tail.slice(separator + 1) : tail;
    const effective = extra.length > 0
      ? `${scripts[scriptName]} ${extra.map((arg) => `'${String(arg).replace(/'/g, "'\\''")}'`).join(' ')}`
      : scripts[scriptName];
    return analyzeCommand(effective, depth + 1);
  }

  if (subcommand === 'exec' || subcommand === 'x' || subcommand === 'dlx' || PACKAGE_RUNNERS.has(tool)) {
    const start = PACKAGE_RUNNERS.has(tool) ? 0 : index + 1;
    let toolIndex = start;
    while (toolIndex < args.length && args[toolIndex].startsWith('-')) {
      const flag = args[toolIndex];
      toolIndex += 1;
      if (!flag.includes('=') && (flag === '--package' || flag === '-p') && toolIndex < args.length) {
        toolIndex += 1;
      }
    }
    if (toolIndex >= args.length) {return null;}
    const effective = args.slice(toolIndex);
    return analyzeTokens(effective, depth + 1);
  }
  return null;
}

function analyzeTokens(tokens, depth) {
  if (depth > MAX_DEPTH) {return null;}
  const stripped = stripLeading(tokens);
  if (stripped.length === 0) {return null;}

  const [executable, ...args] = stripped;
  const tool = basename(executable).replace(/\.(?:js|mjs|cjs)$/i, '');

  if (SHELLS.has(tool)) {
    const flagIndex = args.findIndex((arg) => /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));
    if (flagIndex >= 0 && args[flagIndex + 1] !== undefined) {
      return analyzeCommand(args[flagIndex + 1], depth + 1);
    }
    return null;
  }
  if (tool === 'eval') {return analyzeCommand(args.join(' '), depth + 1);}

  if (tool === 'clasp') {return classifyClasp(args);}

  if (tool === 'node' || tool === 'nodejs') {
    const evalIndex = args.findIndex((arg) => (
      arg === '-e' || arg === '--eval' || arg === '-p' || arg === '--print'
      || arg.startsWith('--eval=') || arg.startsWith('--print=')
    ));
    if (evalIndex >= 0) {
      const flag = args[evalIndex];
      const inline = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1) : args[evalIndex + 1];
      if (inline !== undefined) {return analyzeInlineCode(inline);}
    }
    const scriptIndex = args.findIndex((arg) => !arg.startsWith('-'));
    if (scriptIndex < 0) {return null;}
    const script = args[scriptIndex];
    if (/clasp/i.test(script)) {return classifyClasp(args.slice(scriptIndex + 1));}
    return null;
  }
  if (tool === 'python' || tool === 'python3') {
    const codeIndex = args.findIndex((arg) => arg === '-c' || arg === '--command');
    if (codeIndex >= 0 && args[codeIndex + 1]) {return analyzeInlineCode(args[codeIndex + 1]);}
    return null;
  }

  if (PACKAGE_MANAGERS.has(tool)) {return analyzePackageManager(tool, args, depth);}
  if (PACKAGE_RUNNERS.has(tool)) {
    let index = 0;
    while (index < args.length && args[index].startsWith('-')) {
      const flag = args[index];
      index += 1;
      if (!flag.includes('=') && (flag === '--package' || flag === '-p') && index < args.length) {
        index += 1;
      }
    }
    if (index >= args.length) {return null;}
    return analyzeTokens(args.slice(index), depth + 1);
  }

  if (CLOUD_CLIS.has(tool)) {
    const harmless = args.every((arg) => /^(?:--version|-v|version|--help|-h)$/.test(arg));
    return harmless ? null : { reason: 'Cloud CLI can modify production Google resources', detail: tool };
  }

  if (NETWORK_TOOLS.has(tool)) {return analyzeNetwork(tool, args);}

  return null;
}

function analyzeCommand(command, depth) {
  if (depth > MAX_DEPTH) {return null;}
  for (const segment of tokenize(command)) {
    const hit = analyzeTokens(segment, depth);
    if (hit) {return hit;}
  }
  return null;
}

function deny(reason, detail) {
  const message = `Production safety guard blocked this command: ${reason}${detail ? ` (${detail})` : ''}. `
    + 'The guard blocks when it cannot positively confirm a Bash command is read-only and local. '
    + 'Deployment, code push, remote function execution, production workbook/configuration access and live provider operations require explicit owner authorization in the current task. '
    + 'Source inspection, read-only commands and mocked/local validation remain allowed.';
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: message,
    },
  }));
}

function main() {
  let raw;
  try {
    raw = readFileSync(0, 'utf8');
  } catch (error) {
    deny('the guard could not read the hook payload', error && error.message ? error.message : 'stdin unavailable');
    return;
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    deny('the guard could not parse the hook payload', 'malformed JSON on stdin');
    return;
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    deny('the guard received an invalid hook payload', 'expected a JSON object');
    return;
  }

  if (payload.tool_name !== 'Bash') {
    // The PreToolUse matcher scopes this hook to Bash only; other tool events are
    // not this guard's responsibility.
    return;
  }

  const command = payload.tool_input && payload.tool_input.command;
  if (typeof command !== 'string' || command.trim() === '') {
    deny('the guard received a Bash command it could not evaluate', 'missing or empty command');
    return;
  }

  try {
    const hit = analyzeCommand(command, 0);
    if (hit) { deny(hit.reason, hit.detail); }
  } catch (error) {
    deny('the guard failed while evaluating the command', error && error.message ? error.message : 'internal evaluation error');
  }
}

main();
