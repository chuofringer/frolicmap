import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { use3DToggle } from '../use3DToggle'
import { useMapStore } from '@/stores/useMapStore'

// Minimal stand-in for the MapLibre MapRef: a stub map with a pitch source
// of truth and an event emitter.
function makeMapRef(initialPitch: number) {
  const listeners = new Set<() => void>()
  const map = {
    _pitch: initialPitch,
    getPitch: () => map._pitch,
    on: (_e: string, fn: () => void) => listeners.add(fn),
    off: (_e: string, fn: () => void) => listeners.delete(fn),
    easeTo: vi.fn((opts: { pitch?: number }) => {
      map._pitch = opts.pitch ?? map._pitch
      listeners.forEach((fn) => fn())
    }),
  }
  return {
    getMap: () => map,
    map,
  }
}

beforeEach(() => {
  useMapStore.setState({ mapInstance: null, basemap: 'light' })
})

describe('use3DToggle', () => {
  it('initialises is3D from the live map pitch, not from a synchronous 0', () => {
    const ref = makeMapRef(60)
    useMapStore.setState({ mapInstance: ref as never })
    const { result } = renderHook(() => use3DToggle())
    expect(result.current.is3D).toBe(true)
  })

  it('is a boolean, and flips when the map pitch crosses the threshold', () => {
    const ref = makeMapRef(0)
    useMapStore.setState({ mapInstance: ref as never })
    const { result } = renderHook(() => use3DToggle())
    expect(result.current.is3D).toBe(false)
    act(() => { ref.map.easeTo({ pitch: 60 }) })
    expect(result.current.is3D).toBe(true)
  })
})
