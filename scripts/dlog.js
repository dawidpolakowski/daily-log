#!/usr/bin/env node
// One command for a daily entry: write (or extend) today's log, rebuild the
// index, commit and push.
//
//   dlog "Worked on a website" website   log this text (tags optional)
//   dlog                                 suggest a sentence, then ask
//   dlog --remind                        same, but silent if today has a log
//
// The suggestion only names kinds of work ("games, videos"), never projects.
import { execFile } from 'node:child_process';
import { access, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildIndex, extractTags, INDEX_FILE, LOG_DIR, todayKey } from './lib.js';

const run = promisify(execFile);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE = process.env.DLOG_ROOT || path.resolve(REPO, '../..');
const SCAN_MS = 10_000;

/** Workspace folder -> tag and wording. Folders not listed are ignored. */
const KINDS = {
  apps: { tag: 'apps', text: 'apps' },
  mobile: { tag: 'apps', text: 'apps' },
  games: { tag: 'games', text: 'games' },
  video: { tag: 'video', text: 'videos' },
  www: { tag: 'website', text: 'websites' },
  book: { tag: 'book', text: 'a book' },
  music: { tag: 'music', text: 'music' },
};

/** Words in a typed sentence -> tag, used when no tags are given. */
const TAG_WORDS = [
  [/\bgames?\b/i, 'games'],
  [/\bandroid\b/i, 'android'],
  [/\bapps?\b/i, 'apps'],
  [/\b(videos?|films?|filming)\b/i, 'video'],
  [/\b(websites?|web)\b/i, 'website'],
  [/\b(books?|writing)\b/i, 'book'],
  [/\bmusic\b/i, 'music'],
  [/\bai\b/i, 'ai'],
];

const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'build', 'target', 'venv', '__pycache__', 'vendor',
]);

const git = async (...args) => (await run('git', args, { cwd: REPO })).stdout.trim();

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/** True once any file under dir was modified since the given time. */
async function touchedSince(dir, since, deadline) {
  if (Date.now() > deadline) return false;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);

  const files = entries.filter((e) => e.isFile());
  const fresh = await Promise.all(files.map(async (e) => {
    const info = await stat(path.join(dir, e.name)).catch(() => null);
    return Boolean(info) && info.mtimeMs >= since;
  }));
  if (fresh.includes(true)) return true;

  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
    if (await touchedSince(path.join(dir, e.name), since, deadline)) return true;
  }
  return false;
}

async function committedSince(dir, since) {
  if (!(await exists(path.join(dir, '.git')))) return false;
  try {
    const args = ['-C', dir, 'log', '--all', '-1', `--since=${Math.floor(since / 1000)}`, '--format=%h'];
    return Boolean((await run('git', args)).stdout.trim());
  } catch {
    return false;
  }
}

/** Kinds of work with a commit or a changed file today. */
async function detectKinds() {
  const since = new Date().setHours(0, 0, 0, 0);
  const deadline = Date.now() + SCAN_MS;

  const active = await Promise.all(Object.keys(KINDS).map(async (folder) => {
    const base = path.join(WORKSPACE, folder);
    const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
    const dirs = entries
      .filter((e) => e.isDirectory())
      .map((e) => path.join(base, e.name))
      .filter((dir) => path.relative(dir, REPO) !== '');

    const commits = await Promise.all(dirs.map((dir) => committedSince(dir, since)));
    if (commits.includes(true)) return folder;

    const touched = await Promise.all(dirs.map((dir) => touchedSince(dir, since, deadline)));
    return touched.includes(true) ? folder : null;
  }));

  const kinds = new Map();
  for (const folder of active) {
    if (folder) kinds.set(KINDS[folder].tag, KINDS[folder]);
  }
  return [...kinds.values()];
}

function joinWords(words) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

function guessTags(text) {
  return TAG_WORDS.filter(([re]) => re.test(text)).map(([, tag]) => tag);
}

function titleFor(tags) {
  const words = joinWords(tags.map((tag) => (tag === 'ai' ? 'AI' : tag)));
  return words ? words[0].toUpperCase() + words.slice(1) : 'Daily log';
}

function newLog(dateKey, text, tags) {
  const tagSection = tags.length ? `\n## Tags\n- ${tags.join(', ')}\n` : '';
  return `# ${titleFor(tags)}\n\n## Date\n${dateKey}\n\n## Work done\n- ${text}\n${tagSection}`;
}

/** Add a bullet under "## Work done" and merge the tags. */
function extendLog(markdown, text, tags) {
  const lines = markdown.trimEnd().split(/\r?\n/);
  const isHeading = (line) => /^#{1,6}\s/.test(line);

  let start = lines.findIndex((line) => /^##\s+work done\b/i.test(line));
  if (start === -1) {
    lines.push('', '## Work done');
    start = lines.length - 1;
  }
  let end = start + 1;
  while (end < lines.length && !isHeading(lines[end])) end += 1;
  const body = lines.slice(start + 1, end).filter((line) => line.trim() && line.trim() !== '-');
  const rest = lines.slice(end);
  lines.splice(start + 1, lines.length, ...body, `- ${text}`, ...(rest.length ? ['', ...rest] : []));

  const merged = [...new Set([...extractTags(markdown), ...tags])];
  if (merged.length) {
    const at = lines.findIndex((line) => /^#{1,6}\s+tags\b/i.test(line));
    if (at === -1) lines.push('', '## Tags', `- ${merged.join(', ')}`);
    else lines.splice(at + 1, lines[at + 1] === undefined || isHeading(lines[at + 1]) ? 0 : 1, `- ${merged.join(', ')}`);
  }

  return `${lines.join('\n')}\n`;
}

/** Ask with a suggestion. Returns { text, tags }, or null to skip. */
async function ask() {
  console.log('Checking what you worked on today...');
  const kinds = await detectKinds();
  const suggestion = kinds.length ? `Worked on ${joinWords(kinds.map((k) => k.text))}.` : '';

  console.log(suggestion ? `\nSuggestion: ${suggestion}` : '\nNo changes found today.');
  console.log(suggestion
    ? 'Enter = use it, or type your own sentence, n = skip'
    : 'Type a sentence, or press Enter to skip');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question('> ')).trim();
  rl.close();

  if (/^n(o|ie)?$/i.test(answer)) return null;
  if (answer) return { text: answer, tags: guessTags(answer) };
  return suggestion ? { text: suggestion, tags: kinds.map((k) => k.tag) } : null;
}

async function syncWithRemote() {
  const branch = await git('branch', '--show-current');
  if (branch !== 'main') throw new Error(`daily-log is on branch "${branch}", expected main.`);

  try {
    await git('fetch', '--quiet', 'origin', 'main');
  } catch {
    console.log('Could not reach GitHub, continuing offline.');
    return;
  }
  if (Number(await git('rev-list', '--count', 'HEAD..origin/main'))) {
    await git('merge', '--ff-only', '--quiet', 'origin/main');
  }
}

async function main() {
  process.chdir(REPO);

  const args = process.argv.slice(2);
  const remind = args[0] === '--remind';
  if (remind) args.shift();
  if (args[0]?.startsWith('-')) {
    console.log('Usage: dlog ["What I did today" [tag,tag]]');
    return;
  }

  // Fixed at the start, so answering after midnight still logs the right day.
  const dateKey = todayKey();
  const file = path.join(LOG_DIR, dateKey.slice(0, 7), `${dateKey}.md`);
  if (remind && await exists(file)) return;

  const [typed, ...rest] = args;
  // PowerShell splits games,android into two arguments, so accept both forms.
  const typedTags = rest.join(',').split(/[,;\s]+/).filter(Boolean);
  const entry = typed?.trim()
    ? { text: typed, tags: typedTags.length ? typedTags : guessTags(typed) }
    : await ask();
  if (!entry) {
    console.log('Skipped, nothing was saved.');
    return;
  }

  const text = entry.text.replace(/\s+/g, ' ').replace(/\s*\u2014\s*/g, ' - ').trim();

  await syncWithRemote();

  const isNew = !(await exists(file));
  await mkdir(path.dirname(file), { recursive: true });
  const markdown = isNew
    ? newLog(dateKey, text, entry.tags)
    : extendLog(await readFile(file, 'utf8'), text, entry.tags);
  await writeFile(file, markdown);
  await buildIndex();

  // Commit only these two files, whatever else is changed or staged.
  await git('add', '--', file, INDEX_FILE);
  await git('commit', '--quiet', '-m', `${isNew ? 'Add' : 'Update'} log ${dateKey}`, '--', file, INDEX_FILE);
  console.log(`Saved: ${text}`);

  try {
    await git('push', '--quiet', 'origin', 'main');
    console.log('Published to GitHub.');
  } catch (error) {
    console.error(`Saved locally, but the push failed. The next dlog will push it too.\n${error.stderr || error.message}`);
    process.exitCode = 1;
  }

  if (remind) await new Promise((resolve) => { setTimeout(resolve, 3000); });
}

main().catch(async (error) => {
  console.error(`dlog failed: ${error.stderr || error.message}`);
  process.exitCode = 1;
  // Keep the reminder window open long enough to read the error.
  if (process.argv.includes('--remind')) await new Promise((resolve) => { setTimeout(resolve, 30_000); });
});
