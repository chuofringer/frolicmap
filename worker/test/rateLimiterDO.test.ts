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
  }
}

async function admit(doObj: RateLimiterDO, nowSecs = 0) {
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
