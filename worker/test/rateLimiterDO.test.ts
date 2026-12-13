import { describe, it, expect } from 'vitest'
import { RateLimiterDO } from '../src/do/RateLimiterDO'

function makeHarness() {
  const store = new Map<string, unknown>()
  let alarm: number | null = null
  const fakeStorage = {
    get: async (k: string) => store.get(k),
    put: async (k: string, v: unknown) => { store.set(k, v) },
    getAlarm: async () => alarm,
    setAlarm: async (t: number) => { alarm = t },
    deleteAll: async () => { store.clear(); alarm = null },
  }
  // The DO class is environment-agnostic — a mock storage is a faithful
  // stand-in for DurableObjectStorage in this unit test.
  const doObj = new RateLimiterDO({ storage: fakeStorage } as unknown as DurableObjectState, {})
  return {
    doObj,
    currentAlarm: () => alarm,
    setAlarmDirectly: (t: number | null) => { alarm = t },
    fireAlarm: () => doObj.alarm(),
  }
}

async function admit(doObj: RateLimiterDO) {
  const res = await doObj.fetch(
    new Request('http://do/limit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ limit: 100, windowMs: 60_000 }),
    }),
  )
  return res.json() as Promise<{ success: boolean }>
}

describe('RateLimiterDO — alarm scheduling', () => {
  it('an alarm firing while the key is active must NOT clear its state', async () => {
    const { doObj, fireAlarm } = makeHarness()
    await admit(doObj)
    // Simulate the stale-alarm scenario: alarm fires while this key is
    // still being hit (it was scheduled far out and never refreshed).
    await fireAlarm()
    // State must survive — the fixed window must not reset early.
    const r = await admit(doObj)
    expect(r.success).toBe(true)
    const res2 = await doObj.fetch(
      new Request('http://do/limit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ limit: 2, windowMs: 60_000 }),
      }),
    )
    const r2 = (await res2.json()) as { success: boolean }
    // Second admits: 1 (first) + 1 (after fire) = 2, so the third must be denied.
    expect(r2.success).toBe(false)
  })

  it('sets the cleanup alarm on the first admitted request', async () => {
    const { doObj, currentAlarm } = makeHarness()
    const before = Date.now()
    const r = await admit(doObj)
    expect(r.success).toBe(true)
    expect(currentAlarm()).toBeGreaterThanOrEqual(before + 60_000 * 3)
  })

  it('does NOT rewrite the alarm while it is far from firing', async () => {
    const { doObj, currentAlarm, setAlarmDirectly } = makeHarness()
    const t0 = Date.now()
    await admit(doObj)
    // Simulate an alarm already sitting ~2 windows out (far from firing).
    setAlarmDirectly(t0 + 60_000 * 2)
    await admit(doObj)
    expect(currentAlarm()).toBe(t0 + 60_000 * 2)
  })

  it('refreshes the alarm when it is close to firing', async () => {
    const { doObj, currentAlarm, setAlarmDirectly } = makeHarness()
    const t0 = Date.now()
    // Simulate an alarm about to fire within this window.
    setAlarmDirectly(t0 + 30_000)
    await admit(doObj)
    expect(currentAlarm()).toBeGreaterThan(t0 + 60_000 * 3 - 1_000)
  })
})
