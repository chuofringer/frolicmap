import { useEffect, useState } from 'react'
import { useMapStore } from '@/stores/useMapStore'
import { basemapSupports3D } from '@/config/mapStyle'

/**
 * Shared 3D-tilt toggle state + handler, extracted from MapControls so the
 * desktop control and the mobile ⋯ expander row (revision 4) drive the same
 * behavior. `is3D` reflects the live map pitch (aria-pressed source of truth);
 * `toggle3D` eases between flat and 60° pitch.
 */
export function use3DToggle() {
  const mapRef = useMapStore((s) => s.mapInstance)
  const basemap = useMapStore((s) => s.basemap)
  // Store a boolean, not the raw pitch — every pitch frame (a camera move
  // emits dozens per second) would otherwise re-render both toggle buttons.
  // Lazy initial state reads the live map: a freshly mounted toggle starts at
  // 0 in React state even when the map is already tilted (e.g. mounted after
  // the map loaded or after a deep-link easeTo).
  const [is3D, setIs3D] = useState(() => (mapRef ? mapRef.getMap().getPitch() > 5 : false))

  useEffect(() => {
    if (!mapRef) return
    const map = mapRef.getMap()
    const onPitch = () => setIs3D(map.getPitch() > 5)
    map.on('pitch', onPitch)
    return () => { map.off('pitch', onPitch) }
  }, [mapRef])

  const toggle3D = () => {
    const m = mapRef?.getMap()
    if (!m) return
    const isFlat = m.getPitch() < 5
    m.easeTo({ pitch: isFlat ? 60 : 0, duration: 400 })
  }

  return { is3D, supports3D: basemapSupports3D(basemap), toggle3D }
}
