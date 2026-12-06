// Minimal, dependency-free replacement for the parts of @actions/core we need.
import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { EOL } from 'node:os';

function escapeData(value) {
  return String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeProperty(value) {
  return escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

export function issueCommand(command, properties, message) {
  const props = Object.entries(properties || {})
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${escapeProperty(v)}`)
    .join(',');
  process.stdout.write(`::${command}${props ? ` ${props}` : ''}::${escapeData(message)}${EOL}`);
}

export function getInput(name, { required = false, trim = true } = {}) {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  let value = process.env[key] ?? '';
  if (trim) value = value.trim();
  if (required && !value) throw new Error(`Input required and not supplied: ${name}`);
  return value;
}

export function getBooleanInput(name, defaultValue = false) {
  const value = getInput(name).toLowerCase();
  if (!value) return defaultValue;
  if (['true', 'yes', 'y', '1', 'on'].includes(value)) return true;
  if (['false', 'no', 'n', '0', 'off'].includes(value)) return false;
  throw new TypeError(`Input "${name}" must be true or false, got "${value}"`);
}

export function getIntInput(name, defaultValue, { min = -Infinity, max = Infinity } = {}) {
  const raw = getInput(name);
  if (!raw) return defaultValue;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new TypeError(`Input "${name}" must be an integer, got "${raw}"`);
  if (value < min || value > max) {
    throw new RangeError(`Input "${name}" must be between ${min} and ${max}, got ${value}`);
  }
  return value;
}

export function getChoiceInput(name, choices, defaultValue) {
  const value = getInput(name).toLowerCase();
  if (!value) return defaultValue;
  if (!choices.includes(value)) {
    throw new TypeError(`Input "${name}" must be one of: ${choices.join(', ')} (got "${value}")`);
  }
  return value;
}

/**
 * Split a list input on newlines and on commas that are not inside {braces},
 * so glob patterns like "**\/*.{js,ts}" survive intact.
 */
export function splitList(raw) {
  const items = [];
  let current = '';
  let depth = 0;
  for (const ch of String(raw ?? '')) {
    if (ch === '{') depth++;
    if (ch === '}') depth = Math.max(0, depth - 1);
    if (ch === '\n' || ch === '\r' || (ch === ',' && depth === 0)) {
      items.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  items.push(current);
  return items.map((s) => s.trim()).filter(Boolean);
}

export function getListInput(name) {
  return splitList(getInput(name, { trim: false }));
}

export function setOutput(name, value) {
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  const file = process.env.GITHUB_OUTPUT;
  if (file) {
    const delimiter = `ghadelimiter_${randomUUID()}`;
    appendFileSync(file, `${name}<<${delimiter}${EOL}${str}${EOL}${delimiter}${EOL}`);
  } else {
    info(`output ${name}=${str}`);
  }
}

export function appendSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}${EOL}`);
}

export function setSecret(value) {
  if (value) issueCommand('add-mask', {}, value);
}

export function info(message) {
  process.stdout.write(`${message}${EOL}`);
}

export function debug(message) {
  issueCommand('debug', {}, message);
}

export function notice(message, properties) {
  issueCommand('notice', properties, message);
}

export function warning(message, properties) {
  issueCommand('warning', properties, message);
}

export function error(message, properties) {
  issueCommand('error', properties, message);
}

export function setFailed(message) {
  process.exitCode = 1;
  error(message);
}

export function startGroup(name) {
  issueCommand('group', {}, name);
}

export function endGroup() {
  issueCommand('endgroup', {}, '');
}
