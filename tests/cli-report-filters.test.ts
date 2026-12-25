import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HealEvent } from '../src/types';

describe('pw-self-heal report filters', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pwheal-filters-'));
  const file = join(dir, 'heal-events.jsonl');
  const argv = process.argv;
  const exitCode = process.exitCode;

  beforeAll(() => {
    const start = Date.parse('2026-01-01T00:00:00Z');
    const heal = (timestamp: number, testId: string, original: string): HealEvent => ({
      timestamp, testId, original, healed: '#new', score: 0.9,
      mode: 'heuristic', candidatesEvaluated: 3, elapsedMs: 12,
    });
    const events = [
      heal(start - 1, 'login', '#old'),
      heal(start, 'login', '#email'),
      heal(start + 1, 'login-admin', '#admin'),
    ];
    writeFileSync(file, events.map((e) => JSON.stringify(e)).join('\n'));
  });

  afterEach(() => {
    process.argv = argv;
    process.exitCode = exitCode;
    vi.restoreAllMocks();
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function runCli(...args: string[]) {
    vi.resetModules();
    process.argv = [process.execPath, 'pw-self-heal', ...args];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await import('../src/cli');
    return log.mock.calls.map(([line]) => line).join('\n');
  }

  const report = (...args: string[]) => runCli('report', '--in', file, ...args);

  it('lists both optional filters in the usage text', async () => {
    const usage = await runCli();
    expect(usage).toContain('[--since <iso>]');
    expect(usage).toContain('[--test <id>]');
  });

  it('combines an inclusive --since with an exact --test match before summarizing', async () => {
    const summary = JSON.parse(await report('--since', '2026-01-01', '--test', 'login', '--json'));
    expect(summary.total).toBe(1);
    expect(summary.topHealed).toEqual([{ original: '#email', healed: '#new', count: 1 }]);
  });

  it('filters the text report by timestamp alone, including the time zone offset', async () => {
    const text = await report('--since', '2026-01-01T01:00:00+01:00');
    expect(text).toContain('#email');
    expect(text).toContain('#admin');
    expect(text).not.toContain('#old');
  });

  it('filters both the HTML count and rows by test ID alone', async () => {
    const out = join(dir, 'report.html');
    expect(await report('--test', 'login', '--html', out)).toContain('(2 heals)');
    const html = readFileSync(out, 'utf-8');
    expect(html).toContain('#old');
    expect(html).toContain('#email');
    expect(html).not.toContain('#admin');
  });

  it('keeps the empty report behavior when nothing matches', async () => {
    expect(await report('--test', 'unknown')).toBe('No heal events found.');
  });

  it('returns a zeroed JSON summary when the cutoff is after the last heal', async () => {
    const summary = JSON.parse(await report('--since', '2026-01-02', '--json'));
    expect(summary).toMatchObject({ total: 0, avgScore: 0, avgLatencyMs: 0, topHealed: [] });
  });

  it.each([['--since', 'not-a-date'], ['--since'], ['--test']])(
    'rejects invalid or missing filter values (case %#) without printing a summary',
    async (...args) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await report(...args, '--json')).toBe('');
      expect(error).toHaveBeenCalledWith(expect.stringContaining(args[0]));
      expect(process.exitCode).toBe(1);
    },
  );
});
