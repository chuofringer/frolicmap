import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useDragToDismiss } from '../useDragToDismiss'

function fire(props: Record<string, unknown>) {
  return {
    clientY: 0,
    pointerId: 1,
    currentTarget: { setPointerCapture: () => {} },
    ...props,
  }
}

describe('useDragToDismiss', () => {
  it('dismisses past the threshold on pointer up', () => {
    const onDismiss = vi.fn()
    const { result } = renderHook(() => useDragToDismiss(onDismiss, 100))
    act(() => result.current.grabberProps.onPointerDown(fire({ clientY: 0 }) as never))
    act(() => result.current.grabberProps.onPointerMove(fire({ clientY: 150 }) as never))
    act(() => result.current.grabberProps.onPointerUp(fire({}) as never))
    expect(onDismiss).toHaveBeenCalledOnce()
  })

  it('snaps back on pointer cancel instead of dismissing', () => {
    const onDismiss = vi.fn()
    const { result } = renderHook(() => useDragToDismiss(onDismiss, 100))
    act(() => result.current.grabberProps.onPointerDown(fire({ clientY: 0 }) as never))
    act(() => result.current.grabberProps.onPointerMove(fire({ clientY: 150 }) as never))
    act(() => result.current.grabberProps.onPointerCancel(fire({}) as never))
    expect(onDismiss).not.toHaveBeenCalled()
    expect(result.current.offset).toBe(0)
    expect(result.current.dragging).toBe(false)
  })
})
