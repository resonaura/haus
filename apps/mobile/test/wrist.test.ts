/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** What goes over the bridge to `modules/haus-wrist`. The module itself runs only on a phone. */
import { describe, expect, it, vi } from 'vitest';
import { createWristRadio, type NativeWrist } from '../src/platform/wrist/radio';

function module() {
  let request: ((event: { id: string; body: string; waited: number }) => void) | undefined;
  const calls: string[] = [];
  const answers: (readonly [string, unknown])[] = [];
  const native: NativeWrist = {
    supported: true,
    watch: () => null,
    push: (glance) => void calls.push(`push ${glance}`),
    answer: (id, body) => void answers.push([id, JSON.parse(body)]),
    invite: async (invitation) => {
      calls.push(`invite ${invitation}`);
      return true;
    },
    listen: () => void calls.push('listen'),
    addListener: (event: string, fn: (...args: never[]) => void) => {
      if (event === 'request') {
        calls.push('subscribe');
        request = fn as typeof request;
      }
      return { remove: () => (request = undefined) };
    },
  };
  return {
    native,
    calls,
    answers,
    ask: (body: string, waited = 0) => request?.({ id: 'q1', body, waited }),
  };
}

describe('the bridge to a watch', () => {
  it('asks for what waited only when somebody listens', () => {
    const { native, calls } = module();
    createWristRadio(native).onRequest(async () => ({}));
    expect(calls).toEqual(['subscribe', 'listen']);
  });

  it('answers every request, also a broken one and one that failed', async () => {
    const { native, answers, ask } = module();
    const answer = vi.fn(async (_request: unknown, _delayed: number) => ({ gone: true as const }));
    createWristRadio(native).onRequest(answer);
    ask('{"ask":"glance"}', 1_200);
    await vi.waitFor(() => expect(answers).toEqual([['q1', { gone: true }]]));
    expect(answer).toHaveBeenLastCalledWith({ ask: 'glance' }, 1_200);
    ask('{');
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(answer).toHaveBeenLastCalledWith(undefined, 0);
    answer.mockRejectedValueOnce(new Error('no'));
    ask('{"ask":"glance"}');
    await vi.waitFor(() => expect(answers[2]).toEqual(['q1', {}]));
  });

  it('leaves an empty picture for no home, and has no watch until there is one', () => {
    const { native, calls } = module();
    const radio = createWristRadio(native);
    radio.push(undefined);
    expect(calls).toEqual(['push ']);
    expect(radio.watch()).toBeUndefined();
  });
});
