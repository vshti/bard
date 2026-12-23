import { describe, expect, it, vi } from 'vitest';
import { checkA, checkB, signIn, whileBusy, type CheckAudio } from '../../dev/androidCheck';

const TOKEN = 'secret-token';
const ID = 'secret-id';
const NAME = 'Secret Book.m4b';

const bard = {
  getToken: vi.fn(async () => ({ token: TOKEN })),
  signIn: vi.fn(async () => ({ granted: true })),
  signOut: vi.fn(async () => {}),
};

function drive(range: () => Response, list: () => Response = () => Response.json({ files: [] })) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url.includes('alt=media')) return range();
    if (url.includes('appDataFolder')) return list();
    return Response.json({ files: [{ id: 'tiny', name: 'a.mp3', size: '10' }, { id: ID, name: NAME, size: '900000' }] });
  });
}

const part = (status: number, bytes: number) => () => new Response(new Uint8Array(bytes), { status });

async function runA(fetchFn: ReturnType<typeof drive>) {
  const lines: string[] = [];
  await checkA(bard, fetchFn as typeof fetch, (l) => lines.push(l));
  const text = lines.join('\n');
  for (const secret of [TOKEN, ID, NAME, 'Secret']) expect(text).not.toContain(secret);
  return { text, last: lines.at(-1) };
}

describe('check A', () => {
  it('passes on 200 and a 206 with 64 KB, and shows statuses and byte counts', async () => {
    const fetchFn = drive(part(206, 65536));
    const { text, last } = await runA(fetchFn);
    expect(last).toBe('CHECK A: PASS');
    expect(text).toContain('App folder: HTTP 200, 12 bytes');
    expect(text).toContain('64 KB of audio: HTTP 206, 65536 bytes');
    for (const [url, init] of fetchFn.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/www\.googleapis\.com\/drive\/v3\/files/);
      expect(String(url)).not.toContain(TOKEN);
      expect(init?.method ?? 'GET').toBe('GET');
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);
    }
    expect(new Headers(fetchFn.mock.calls.at(-1)![1]?.headers).get('Range')).toBe('bytes=0-65535');
  });

  it('fails when Drive sends the whole file, without reading it', async () => {
    const { text, last } = await runA(drive(part(200, 900_000)));
    expect(text).toContain('64 KB of audio: HTTP 200, wrong status (206 expected)');
    expect(last).toBe('CHECK A: FAIL');
  });

  it('fails when fewer bytes arrive', async () => {
    const { text, last } = await runA(drive(part(206, 1000)));
    expect(text).toContain('HTTP 206, 1000 bytes');
    expect(last).toBe('CHECK A: FAIL');
  });

  it('names the step and the status that failed', async () => {
    const { text, last } = await runA(drive(part(206, 65536), () => new Response('{}', { status: 403 })));
    expect(text).toContain('App folder: HTTP 403');
    expect(last).toBe('CHECK A: FAIL');
  });

  it('says so when the WebView gets no answer', async () => {
    const { text, last } = await runA(vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    expect(text).toContain('App folder: no answer (blocked, or no network)');
    expect(last).toBe('CHECK A: FAIL');
  });

  it('asks once for a new token after a 401', async () => {
    bard.getToken.mockClear();
    const answers = [new Response('', { status: 401 }), Response.json({ files: [] })];
    const { last } = await runA(drive(part(206, 65536), () => answers.shift()!));
    expect(bard.getToken.mock.calls).toEqual([[{ force: false }], [{ force: true }]]);
    expect(last).toBe('CHECK A: PASS');
  });

  it('says that sign-in is needed', async () => {
    bard.getToken.mockRejectedValueOnce(Object.assign(new Error('needs-ui'), { code: 'needs-ui' }));
    const { text, last } = await runA(drive(part(206, 65536)));
    expect(text).toContain('Token: needs-ui. Tap Sign in first.');
    expect(last).toBe('CHECK A: FAIL');
  });
});

async function runB(audio: Partial<CheckAudio>) {
  const lines: string[] = [];
  const close = vi.fn(async () => {});
  await checkB(
    { open: async () => ({ bytes: 1_500_000_000, seconds: 2.04 }), jump: async () => ({ seconds: 1.26 }), close, ...audio },
    (l) => lines.push(l),
    0,
  );
  expect(close).toHaveBeenCalledOnce();
  return { text: lines.join('\n'), last: lines.at(-1) };
}

describe('check B', () => {
  it('jumps to 10, 90 and 50 % and passes when each gives sound within 5 s', async () => {
    const jump = vi.fn(async () => ({ seconds: 1.26 }));
    const { text, last } = await runB({ jump });
    expect(jump.mock.calls).toEqual([[{ percent: 10 }], [{ percent: 90 }], [{ percent: 50 }]]);
    expect(text).toContain('Largest audio file: 1.50 GB, opened in 2.0 s');
    expect(text).toContain('Jump to 90 %: sound after 1.3 s');
    expect(last).toBe('CHECK B: PASS');
  });

  it('fails when one jump takes over 5 s, and still does the others', async () => {
    const jump = vi.fn(async ({ percent }: { percent: number }) => ({ seconds: percent === 90 ? 5.04 : 1 }));
    const { text, last } = await runB({ jump });
    expect(jump).toHaveBeenCalledTimes(3);
    expect(text).toContain('Jump to 90 %: sound after 5.04 s, over 5 s');
    expect(last).toBe('CHECK B: FAIL');
  });

  it('tests the largest file when none is over 1 GB, and says so', async () => {
    const { text, last } = await runB({ open: async () => ({ bytes: 700_000_000, seconds: 1 }) });
    expect(text).toContain('No file is over 1 GB');
    expect(last).toBe('CHECK B: PASS, but only with a file of 0.70 GB');
  });

  it('shows which step failed', async () => {
    const { text, last } = await runB({
      jump: async () => {
        throw new Error('http 403');
      },
    });
    expect(text).toContain('Jump to 10 %: http 403');
    expect(last).toBe('CHECK B: FAIL');
  });

  it('shows why the file could not be opened', async () => {
    const { text, last } = await runB({
      open: async () => {
        throw new Error('token: needs-ui');
      },
    });
    expect(text).toContain('Could not open the file. token: needs-ui');
    expect(last).toBe('CHECK B: FAIL');
  });
});

describe('closing the player', () => {
  it('shows a failure to close after the result, and ends normally', async () => {
    const lines: string[] = [];
    await checkB(
      {
        open: async () => ({ bytes: 1_500_000_000, seconds: 1 }),
        jump: async () => ({ seconds: 1 }),
        close: async () => Promise.reject(new Error('IllegalStateException')),
      },
      (l) => lines.push(l),
      0,
    );
    expect(lines.slice(-2)).toEqual(['CHECK B: PASS', 'Could not close the player. IllegalStateException']);
  });
});

describe('the buttons', () => {
  const button = () => ({ disabled: false });

  it('are off during a check and on again after it', async () => {
    const buttons = [button(), button()];
    const during: boolean[] = [];
    await whileBusy(buttons, () => {}, async () => {
      during.push(...buttons.map((b) => b.disabled));
    });
    expect(during).toEqual([true, true]);
    expect(buttons.some((b) => b.disabled)).toBe(false);
  });

  it('are on again after an unexpected failure, which is shown without its text', async () => {
    const buttons = [button(), button()];
    const lines: string[] = [];
    await whileBusy(buttons, (l) => lines.push(l), async () => Promise.reject(new TypeError('Secret Book.m4b')));
    expect(buttons.some((b) => b.disabled)).toBe(false);
    expect(lines).toEqual(['The check stopped: TypeError']);
  });
});

describe('sign in', () => {
  const run = async () => {
    const lines: string[] = [];
    await signIn(bard, (l) => lines.push(l));
    return lines.join('\n');
  };

  it('tells the owner how it ended', async () => {
    expect(await run()).toBe('Signed in.');
    bard.signIn.mockResolvedValueOnce({ granted: false });
    expect(await run()).toContain('Not signed in');
    bard.signIn.mockRejectedValueOnce(new Error('api 10'));
    expect(await run()).toContain('api 10');
  });
});
