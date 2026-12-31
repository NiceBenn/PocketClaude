jest.mock('react-native-mmkv', () => ({
  createMMKV: () => {
    const data = new Map<string, string>();
    return {
      getString: (key: string) => data.get(key),
      set: (key: string, value: string) => data.set(key, value),
    };
  },
}));

import { clearQueue, enqueueAction, getQueueLength, replayQueue } from '../utils/offline';

const a = { id: 'a', url: 'https://a.example.invalid', token: 'a-test' };
const b = { id: 'b', url: 'https://b.example.invalid', token: 'b-test' };
const action = (server: typeof a, name: string) => ({
  serverId: server.id, url: server.url + '/api/' + name, method: 'PUT', body: { name },
});

beforeEach(() => {
  clearQueue(a);
  clearQueue(b);
  global.fetch = jest.fn().mockResolvedValue({ ok: true });
});

test('a different ID or host cannot replay another server’s queue', async () => {
  enqueueAction(action(a, 'one'));
  await replayQueue(b);
  await replayQueue({ ...a, id: 'b' });
  await replayQueue({ ...a, url: a.url + '.other' });
  expect(fetch).not.toHaveBeenCalled();
  expect(getQueueLength(a)).toBe(1);
  expect(getQueueLength(b)).toBe(0);
  await replayQueue(a);
  expect(fetch).toHaveBeenCalledWith(a.url + '/api/one', expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'Bearer ' + a.token }),
  }));
});

test('acks merge by ID and never erase a new action or another server’s queue', async () => {
  enqueueAction(action(a, 'one'));
  enqueueAction(action(b, 'other'));
  let finish!: (r: { ok: boolean }) => void;
  (fetch as jest.Mock).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = replayQueue(a);
  enqueueAction(action(a, 'two'));
  await replayQueue(a);
  expect(fetch).toHaveBeenCalledTimes(1);
  finish({ ok: true });
  await pending;
  expect(getQueueLength(a)).toBe(1);
  expect(getQueueLength(b)).toBe(1);
  await replayQueue(a);
  expect(fetch).toHaveBeenLastCalledWith(a.url + '/api/two', expect.anything());
});

test('a switched connection stops the rest of the batch', async () => {
  enqueueAction(action(a, 'one'));
  enqueueAction(action(a, 'two'));
  let active = true;
  (fetch as jest.Mock).mockImplementation(async () => { active = false; return { ok: true }; });
  await replayQueue(a, () => active);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(getQueueLength(a)).toBe(1);
});
