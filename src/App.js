import { useRef, useMemo, useState, useEffect } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import { Text3D, Center, RoundedBox } from '@react-three/drei'
import { EffectComposer, Bloom, Noise, ToneMapping, BrightnessContrast } from '@react-three/postprocessing'
import { BlendFunction, ToneMappingMode } from 'postprocessing'
import { Suspense } from 'react'
import * as THREE from 'three'

const FONTS = [
  'https://threejs.org/examples/fonts/helvetiker_bold.typeface.json',
  'https://threejs.org/examples/fonts/helvetiker_regular.typeface.json',
  'https://threejs.org/examples/fonts/gentilis_bold.typeface.json',
  'https://threejs.org/examples/fonts/gentilis_regular.typeface.json',
  'https://threejs.org/examples/fonts/optimer_bold.typeface.json',
  'https://threejs.org/examples/fonts/optimer_regular.typeface.json'
]

const HALF_PI = Math.PI / 2

const CUBE_HALF = 0.56
const OCCLUDER_SIZE = CUBE_HALF * 2 * 0.3
const OCCLUDER_RADIUS = OCCLUDER_SIZE * 0.18
const TEXT_OFFSET = CUBE_HALF * 0.7

const LANDING_THRESHOLD = 2.5
const MAX_ANGULAR_VELOCITY = 8

const LETTER_COLOR = '#ffffff'
const BACKGROUND_COLOR = '#000000'
const UI_TEXT_COLOR = '#cccccc'
const STATUS_DOT_COLOR = '#7fff7f'

const PER_LETTER_SHIFT = {
  2: -0.15 // O
}

const FACE_DEFINITIONS = [
  { rotation: [0, 0, 0], normal: new THREE.Vector3(0, 0, 1), fontIndex: 0 },
  { rotation: [HALF_PI, 0, 0], normal: new THREE.Vector3(0, -1, 0), fontIndex: 1 },
  { rotation: [Math.PI, 0, 0], normal: new THREE.Vector3(0, 0, -1), fontIndex: 2 },
  { rotation: [-HALF_PI, 0, 0], normal: new THREE.Vector3(0, 1, 0), fontIndex: 3 },
  { rotation: [0, HALF_PI, 0], normal: new THREE.Vector3(1, 0, 0), fontIndex: 4 },
  { rotation: [0, -HALF_PI, 0], normal: new THREE.Vector3(-1, 0, 0), fontIndex: 5 }
]

const SCALE_AT_EDGE = 0.85

// Ghost trail parameters
const GHOST_COUNT = 30
const GHOST_DELAY = 0.007
const GHOST_MAX_OPACITY = 0.06
const GHOST_VEL_THRESHOLD = 1.6
// How much older ghosts grow over time. Subtle expansion gives them a soft blurry look.
const GHOST_AGE_SCALE = 0.3
// Exponent on the opacity falloff. Higher = older ghosts fade faster (motion-blur feel).
const GHOST_FADE_CURVE = 2.4

const RESOLVE_SLERP_RATE = 10
const UPRIGHT_QUAT_EPSILON = 0.002

const POST_RESOLVE_COOLDOWN = 0.4

const FACE_UPRIGHT_QUATERNIONS = FACE_DEFINITIONS.map((face) => {
  const e = new THREE.Euler(face.rotation[0], face.rotation[1], face.rotation[2], 'XYZ')
  return new THREE.Quaternion().setFromEuler(e)
})

function clampVelocity(v) {
  if (v > MAX_ANGULAR_VELOCITY) return MAX_ANGULAR_VELOCITY
  if (v < -MAX_ANGULAR_VELOCITY) return -MAX_ANGULAR_VELOCITY
  return v
}

function CubeFace({ char, font, rotation, faceRef, innerRef }) {
  return (
    <group ref={faceRef} rotation={rotation}>
      <group ref={innerRef} position={[0, 0, TEXT_OFFSET]}>
        <Center>
          <Text3D
            font={font}
            size={0.6}
            height={0.3}
            bevelEnabled
            bevelThickness={0.02}
            bevelSize={0.015}
            bevelSegments={4}
            curveSegments={10}>
            {char}
            <meshStandardMaterial color={LETTER_COLOR} metalness={0} roughness={1} />
          </Text3D>
        </Center>
      </group>
    </group>
  )
}

function LetterCube({ char, cubeRef }) {
  const faceRefs = useMemo(() => FACE_DEFINITIONS.map(() => ({ current: null })), [])
  const innerRefs = useMemo(() => FACE_DEFINITIONS.map(() => ({ current: null })), [])

  const tempNormal = useMemo(() => new THREE.Vector3(), [])
  const cameraDir = useMemo(() => new THREE.Vector3(0, 0, 1), [])

  useFrame(() => {
    if (!cubeRef.current) return

    const cubeQuat = cubeRef.current.quaternion

    const dots = FACE_DEFINITIONS.map((face) => {
      tempNormal.copy(face.normal).applyQuaternion(cubeQuat)
      return tempNormal.dot(cameraDir)
    })

    let bestIndex = 0
    let bestDot = -Infinity
    dots.forEach((dot, i) => {
      if (dot > bestDot) {
        bestDot = dot
        bestIndex = i
      }
    })

    FACE_DEFINITIONS.forEach((face, i) => {
      const ref = faceRefs[i].current
      const inner = innerRefs[i].current
      if (!ref || !inner) return

      const isFront = i === bestIndex
      ref.visible = isFront

      if (isFront) {
        const blurFactor = 1 - dots[i]
        const scale = 1 - (1 - SCALE_AT_EDGE) * blurFactor
        inner.scale.x = scale
        inner.scale.y = scale
        inner.scale.z = scale
      } else {
        inner.scale.set(1, 1, 1)
      }
    })
  })

  return (
    <group>
      <RoundedBox args={[OCCLUDER_SIZE, OCCLUDER_SIZE, OCCLUDER_SIZE]} radius={OCCLUDER_RADIUS} smoothness={4}>
        <meshBasicMaterial color={BACKGROUND_COLOR} toneMapped={false} />
      </RoundedBox>

      {FACE_DEFINITIONS.map((face, i) => (
        <Suspense key={i} fallback={null}>
          <CubeFace char={char} font={FONTS[face.fontIndex]} rotation={face.rotation} faceRef={faceRefs[i]} innerRef={innerRefs[i]} />
        </Suspense>
      ))}
    </group>
  )
}

function LetterGhost({ char, ghostRef, faceRefsOut, materialRefsOut }) {
  return (
    <group ref={ghostRef}>
      {FACE_DEFINITIONS.map((face, i) => (
        <Suspense key={i} fallback={null}>
          <group
            ref={(el) => {
              if (el && faceRefsOut) {
                if (!faceRefsOut.current) faceRefsOut.current = []
                faceRefsOut.current[i] = el
              }
            }}
            rotation={face.rotation}>
            <group position={[0, 0, TEXT_OFFSET]}>
              <Center>
                <Text3D
                  font={FONTS[face.fontIndex]}
                  size={0.6}
                  height={0.3}
                  bevelEnabled
                  bevelThickness={0.02}
                  bevelSize={0.015}
                  bevelSegments={4}
                  curveSegments={10}>
                  {char}
                  <meshBasicMaterial
                    ref={(el) => {
                      if (el && materialRefsOut) {
                        if (!materialRefsOut.current) materialRefsOut.current = []
                        materialRefsOut.current[i] = el
                      }
                    }}
                    color={LETTER_COLOR}
                    transparent
                    opacity={0}
                    depthWrite={false}
                  />
                </Text3D>
              </Center>
            </group>
          </group>
        </Suspense>
      ))}
    </group>
  )
}

function computeLandingTarget(currentAngle, velocityDirection, minTravel) {
  if (velocityDirection >= 0) {
    return Math.ceil((currentAngle + minTravel) / HALF_PI) * HALF_PI
  } else {
    return Math.floor((currentAngle - minTravel) / HALF_PI) * HALF_PI
  }
}

function Letter({ char, position, pointer, pointerVelocity, resolveSignal }) {
  const cubeRef = useRef()
  const angularVelX = useRef(0)
  const angularVelY = useRef(0)
  const isLandingX = useRef(false)
  const isLandingY = useRef(false)
  const landingTargetX = useRef(0)
  const landingTargetY = useRef(0)
  const spinDirX = useRef(1)
  const spinDirY = useRef(1)

  const isResolving = useRef(false)
  const targetQuat = useRef(new THREE.Quaternion())
  const lastResolveSignal = useRef(0)
  const cooldownRemaining = useRef(0)

  const rotationHistory = useRef([])
  const ghostRefs = useMemo(() => Array.from({ length: GHOST_COUNT }, () => ({ current: null })), [])
  const ghostFaceRefs = useMemo(() => Array.from({ length: GHOST_COUNT }, () => ({ current: [] })), [])
  const ghostMaterialRefs = useMemo(() => Array.from({ length: GHOST_COUNT }, () => ({ current: [] })), [])

  const tempQuat = useMemo(() => new THREE.Quaternion(), [])
  const tempEuler = useMemo(() => new THREE.Euler(), [])
  const tempNormal = useMemo(() => new THREE.Vector3(), [])
  const cameraDir = useMemo(() => new THREE.Vector3(0, 0, 1), [])

  useFrame((state, delta) => {
    if (!cubeRef.current) return
    if (!pointerVelocity.current) return

    if (resolveSignal.current !== lastResolveSignal.current) {
      lastResolveSignal.current = resolveSignal.current

      const cubeQuat = cubeRef.current.quaternion

      let bestIndex = 0
      let bestQDot = -Infinity
      for (let i = 0; i < FACE_UPRIGHT_QUATERNIONS.length; i++) {
        const d = Math.abs(cubeQuat.dot(FACE_UPRIGHT_QUATERNIONS[i]))
        if (d > bestQDot) {
          bestQDot = d
          bestIndex = i
        }
      }

      if (bestQDot > 1 - UPRIGHT_QUAT_EPSILON) {
        cooldownRemaining.current = POST_RESOLVE_COOLDOWN
        angularVelX.current = 0
        angularVelY.current = 0
        isLandingX.current = false
        isLandingY.current = false
      } else {
        targetQuat.current.copy(FACE_UPRIGHT_QUATERNIONS[bestIndex])
        isResolving.current = true
        isLandingX.current = false
        isLandingY.current = false
        angularVelX.current = 0
        angularVelY.current = 0
        cooldownRemaining.current = POST_RESOLVE_COOLDOWN
      }
    }

    if (cooldownRemaining.current > 0) {
      cooldownRemaining.current = Math.max(0, cooldownRemaining.current - delta)
    }

    if (isResolving.current) {
      const t = 1 - Math.exp(-RESOLVE_SLERP_RATE * delta)
      cubeRef.current.quaternion.slerp(targetQuat.current, t)

      tempEuler.setFromQuaternion(cubeRef.current.quaternion, 'XYZ')
      cubeRef.current.rotation.x = tempEuler.x
      cubeRef.current.rotation.y = tempEuler.y
      cubeRef.current.rotation.z = tempEuler.z

      const qDot = Math.abs(cubeRef.current.quaternion.dot(targetQuat.current))
      if (qDot > 1 - 0.00001) {
        cubeRef.current.quaternion.copy(targetQuat.current)
        tempEuler.setFromQuaternion(cubeRef.current.quaternion, 'XYZ')
        cubeRef.current.rotation.x = tempEuler.x
        cubeRef.current.rotation.y = tempEuler.y
        cubeRef.current.rotation.z = tempEuler.z
        isResolving.current = false
        cooldownRemaining.current = POST_RESOLVE_COOLDOWN
      }
    } else if (cooldownRemaining.current > 0) {
      // Cooldown active: ignore cursor input
    } else {
      const worldPos = new THREE.Vector3()
      cubeRef.current.getWorldPosition(worldPos)

      const dist = worldPos.distanceTo(pointer.current)
      const proximity = Math.max(0, 1 - dist / 2)

      const vx = pointerVelocity.current.x || 0
      const vy = pointerVelocity.current.y || 0

      const drivenVelX = Math.min(proximity * Math.abs(vy) * 1.125, MAX_ANGULAR_VELOCITY)
      const drivenVelY = Math.min(proximity * Math.abs(vx) * 1.125, MAX_ANGULAR_VELOCITY)
      const intendedDirX = -Math.sign(vy) || spinDirX.current
      const intendedDirY = Math.sign(vx) || spinDirY.current

      if (drivenVelX > Math.abs(angularVelX.current) && drivenVelX > LANDING_THRESHOLD) {
        angularVelX.current = clampVelocity(drivenVelX * intendedDirX)
        isLandingX.current = false
        spinDirX.current = intendedDirX
      }
      if (drivenVelY > Math.abs(angularVelY.current) && drivenVelY > LANDING_THRESHOLD) {
        angularVelY.current = clampVelocity(drivenVelY * intendedDirY)
        isLandingY.current = false
        spinDirY.current = intendedDirY
      }

      if (!isLandingX.current) {
        const frictionPerSecond = 0.25
        angularVelX.current *= Math.pow(frictionPerSecond, delta)
        angularVelX.current = clampVelocity(angularVelX.current)

        if (Math.abs(angularVelX.current) < LANDING_THRESHOLD && Math.abs(angularVelX.current) > 0.01) {
          const current = cubeRef.current.rotation.x
          const minTravel = HALF_PI * 1.2
          landingTargetX.current = computeLandingTarget(current, spinDirX.current, minTravel)
          isLandingX.current = true
        }

        cubeRef.current.rotation.x += angularVelX.current * delta
      } else {
        const current = cubeRef.current.rotation.x
        const remaining = landingTargetX.current - current

        if (Math.abs(remaining) < 0.001 && Math.abs(angularVelX.current) < 0.05) {
          cubeRef.current.rotation.x = landingTargetX.current
          angularVelX.current = 0
        } else {
          const landingStrength = 3.5
          const targetVel = remaining * landingStrength
          const blendRate = 4.0
          angularVelX.current += (targetVel - angularVelX.current) * blendRate * delta
          angularVelX.current = clampVelocity(angularVelX.current)
          cubeRef.current.rotation.x += angularVelX.current * delta
        }
      }

      if (!isLandingY.current) {
        const frictionPerSecond = 0.25
        angularVelY.current *= Math.pow(frictionPerSecond, delta)
        angularVelY.current = clampVelocity(angularVelY.current)

        if (Math.abs(angularVelY.current) < LANDING_THRESHOLD && Math.abs(angularVelY.current) > 0.01) {
          const current = cubeRef.current.rotation.y
          const minTravel = HALF_PI * 1.2
          landingTargetY.current = computeLandingTarget(current, spinDirY.current, minTravel)
          isLandingY.current = true
        }

        cubeRef.current.rotation.y += angularVelY.current * delta
      } else {
        const current = cubeRef.current.rotation.y
        const remaining = landingTargetY.current - current

        if (Math.abs(remaining) < 0.001 && Math.abs(angularVelY.current) < 0.05) {
          cubeRef.current.rotation.y = landingTargetY.current
          angularVelY.current = 0
        } else {
          const landingStrength = 3.5
          const targetVel = remaining * landingStrength
          const blendRate = 4.0
          angularVelY.current += (targetVel - angularVelY.current) * blendRate * delta
          angularVelY.current = clampVelocity(angularVelY.current)
          cubeRef.current.rotation.y += angularVelY.current * delta
        }
      }
    }

    const now = state.clock.elapsedTime
    rotationHistory.current.push({
      t: now,
      x: cubeRef.current.rotation.x,
      y: cubeRef.current.rotation.y
    })
    const oldest = now - GHOST_DELAY * (GHOST_COUNT + 1)
    while (rotationHistory.current.length > 0 && rotationHistory.current[0].t < oldest) {
      rotationHistory.current.shift()
    }

    const speed = Math.sqrt(angularVelX.current * angularVelX.current + angularVelY.current * angularVelY.current)
    const speedFactor = Math.min(1, Math.max(0, (speed - GHOST_VEL_THRESHOLD) / (MAX_ANGULAR_VELOCITY - GHOST_VEL_THRESHOLD)))

    for (let g = 0; g < GHOST_COUNT; g++) {
      const ghost = ghostRefs[g].current
      if (!ghost) continue

      const targetTime = now - GHOST_DELAY * (g + 1)
      let entry = rotationHistory.current[0]
      for (let h = 0; h < rotationHistory.current.length; h++) {
        if (rotationHistory.current[h].t <= targetTime) {
          entry = rotationHistory.current[h]
        } else break
      }

      ghost.rotation.x = entry.x
      ghost.rotation.y = entry.y
      ghost.position.set(position[0], position[1], position[2])

      // Age 0 → 1 (newest → oldest)
      const ageNorm = g / GHOST_COUNT
      // Exponential opacity falloff: older ghosts fade out faster than linear,
      // which reads as motion blur rather than evenly-spaced copies
      const fade = Math.pow(1 - ageNorm, GHOST_FADE_CURVE)
      const opacity = speedFactor * GHOST_MAX_OPACITY * fade
      // Older ghosts grow slightly larger to appear softer / more diffuse
      const ageScale = 1 + ageNorm * GHOST_AGE_SCALE
      ghost.scale.setScalar(ageScale)

      tempEuler.set(entry.x, entry.y, 0)
      tempQuat.setFromEuler(tempEuler)

      let ghostBestIndex = 0
      let ghostBestDot = -Infinity
      for (let i = 0; i < FACE_DEFINITIONS.length; i++) {
        tempNormal.copy(FACE_DEFINITIONS[i].normal).applyQuaternion(tempQuat)
        const d = tempNormal.dot(cameraDir)
        if (d > ghostBestDot) {
          ghostBestDot = d
          ghostBestIndex = i
        }
      }

      const faces = ghostFaceRefs[g].current
      const mats = ghostMaterialRefs[g].current
      if (faces && mats) {
        for (let i = 0; i < FACE_DEFINITIONS.length; i++) {
          if (faces[i]) faces[i].visible = i === ghostBestIndex
          if (mats[i]) mats[i].opacity = i === ghostBestIndex ? opacity : 0
        }
      }
    }
  })

  return (
    <>
      {ghostRefs.map((gref, g) => (
        <LetterGhost key={g} char={char} ghostRef={gref} faceRefsOut={ghostFaceRefs[g]} materialRefsOut={ghostMaterialRefs[g]} />
      ))}
      <group ref={cubeRef} position={position}>
        <LetterCube char={char} cubeRef={cubeRef} />
      </group>
    </>
  )
}

function Word({ text, pointer, pointerVelocity, resolveSignal }) {
  const letterWidth = 1.034
  const tightLetterWidth = 0.93
  const wordGap = 1.2
  const firstWordShift = 0.9

  const spaceIndex = text.indexOf(' ')

  let cursor = 0
  const layout = text.split('').map((char, i) => {
    if (char === ' ') {
      cursor += wordGap
      return { char, x: null }
    }
    const x = cursor
    const width = spaceIndex !== -1 && i > spaceIndex ? tightLetterWidth : letterWidth
    cursor += width
    return { char, x }
  })

  const offset = cursor / 2

  return (
    <group>
      {layout.map((item, i) => {
        if (item.x === null) return null
        const wordShift = spaceIndex !== -1 && i < spaceIndex ? firstWordShift : 0
        const letterShift = PER_LETTER_SHIFT[i] || 0
        return (
          <Letter
            key={i}
            char={item.char}
            position={[item.x - offset + wordShift + letterShift, 0, 0]}
            pointer={pointer}
            pointerVelocity={pointerVelocity}
            resolveSignal={resolveSignal}
          />
        )
      })}
    </group>
  )
}

function PointerTracker({ pointer, pointerVelocity }) {
  const lastPos = useRef(new THREE.Vector3())
  const initialized = useRef(false)

  useFrame((state, delta) => {
    const { x, y } = state.pointer
    const vec = new THREE.Vector3(x, y, 0.5).unproject(state.camera)
    const dir = vec.sub(state.camera.position).normalize()
    const distance = -state.camera.position.z / dir.z
    const newPos = state.camera.position.clone().add(dir.multiplyScalar(distance))

    if (initialized.current && delta > 0) {
      const vx = (newPos.x - lastPos.current.x) / delta
      const vy = (newPos.y - lastPos.current.y) / delta
      pointerVelocity.current.x += (vx - pointerVelocity.current.x) * 0.2
      pointerVelocity.current.y += (vy - pointerVelocity.current.y) * 0.2
    } else {
      initialized.current = true
    }

    lastPos.current.copy(newPos)
    pointer.current.copy(newPos)
  })

  return null
}

const uiTextStyle = {
  fontFamily: "'ABC Rom Mono', monospace",
  color: UI_TEXT_COLOR,
  fontSize: '21px',
  letterSpacing: '0.05em',
  userSelect: 'none'
}

const MAX_BLEED_DISTANCE = 0
const FALLOFF_DISTANCE = 100

const MAX_BLUR = 2.6
const MAX_SLOPE = 22
const MAX_INTERCEPT = -2

const EASE_IN_RATE = 8
const EASE_OUT_RATE = 4

const globalCursor = { x: -9999, y: -9999 }
let cursorListenerInitialized = false
function ensureCursorListener() {
  if (cursorListenerInitialized) return
  cursorListenerInitialized = true
  window.addEventListener('mousemove', (e) => {
    globalCursor.x = e.clientX
    globalCursor.y = e.clientY
  })
}

function InkChar({ children }) {
  const spanRef = useRef(null)
  const blurNodeRef = useRef(null)
  const transferNodeRef = useRef(null)
  const filterId = useMemo(() => `ink-${Math.random().toString(36).slice(2)}`, [])

  useEffect(() => {
    ensureCursorListener()
    const el = spanRef.current
    if (!el) return

    let rafId = null
    let currentStrength = 0
    let lastTime = performance.now()

    const tick = () => {
      const now = performance.now()
      const delta = Math.min(0.1, (now - lastTime) / 1000)
      lastTime = now

      const rect = el.getBoundingClientRect()
      const cx = Math.max(rect.left, Math.min(globalCursor.x, rect.right))
      const cy = Math.max(rect.top, Math.min(globalCursor.y, rect.bottom))
      const dx = globalCursor.x - cx
      const dy = globalCursor.y - cy
      const dist = Math.sqrt(dx * dx + dy * dy)

      let targetStrength
      if (dist <= MAX_BLEED_DISTANCE) {
        targetStrength = 1
      } else if (dist >= FALLOFF_DISTANCE) {
        targetStrength = 0
      } else {
        const t = (dist - MAX_BLEED_DISTANCE) / (FALLOFF_DISTANCE - MAX_BLEED_DISTANCE)
        targetStrength = 1 - t * t * (3 - 2 * t)
      }

      const rising = targetStrength > currentStrength
      const rate = rising ? EASE_IN_RATE : EASE_OUT_RATE
      const t = 1 - Math.exp(-rate * delta)
      currentStrength += (targetStrength - currentStrength) * t

      const blur = MAX_BLUR * currentStrength
      const slope = 1 + (MAX_SLOPE - 1) * currentStrength
      const intercept = MAX_INTERCEPT * currentStrength

      if (blurNodeRef.current) {
        blurNodeRef.current.setAttribute('stdDeviation', blur.toFixed(3))
      }
      if (transferNodeRef.current) {
        transferNodeRef.current.setAttribute('slope', slope.toFixed(3))
        transferNodeRef.current.setAttribute('intercept', intercept.toFixed(3))
      }

      rafId = requestAnimationFrame(tick)
    }

    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [])

  return (
    <span ref={spanRef} style={{ filter: `url(#${filterId})`, display: 'inline-block' }}>
      <svg width="0" height="0" style={{ position: 'absolute', width: 0, height: 0 }} aria-hidden="true">
        <defs>
          <filter id={filterId} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur ref={blurNodeRef} in="SourceGraphic" stdDeviation="0" result="blurred" />
            <feComponentTransfer in="blurred" result="thresholded">
              <feFuncA ref={transferNodeRef} type="linear" slope="1" intercept="0" />
            </feComponentTransfer>
          </filter>
        </defs>
      </svg>
      {children}
    </span>
  )
}

function wrapChars(node, keyPrefix = '') {
  if (typeof node === 'string') {
    return node.split('').map((c, i) => <InkChar key={`${keyPrefix}c${i}`}>{c === ' ' ? '\u00A0' : c}</InkChar>)
  }
  if (Array.isArray(node)) {
    return node.map((child, i) => wrapChars(child, `${keyPrefix}a${i}-`))
  }
  if (node && node.props && node.props.children !== undefined) {
    const newChildren = wrapChars(node.props.children, `${keyPrefix}e-`)
    return { ...node, props: { ...node.props, children: newChildren } }
  }
  return node
}

function InkBleedText({ children, style }) {
  return <div style={{ ...style, position: 'absolute' }}>{wrapChars(children)}</div>
}

// Pulsing green status dot with a slow soft glow behind it.
// Wrapper, dot, and glow all share the same 14x14 footprint and same center point.
function StatusDot() {
  return (
    <span
      style={{
        position: 'relative',
        display: 'inline-block',
        width: '14px',
        height: '14px',
        verticalAlign: 'middle'
      }}>
      <style>{`
        @keyframes statusGlowPulse {
          0%, 100% {
            opacity: 0.4;
            transform: translate(-50%, -50%) scale(1);
          }
          50% {
            opacity: 0.9;
            transform: translate(-50%, -50%) scale(1.8);
          }
        }
      `}</style>
      <span
        style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          width: '14px',
          height: '14px',
          borderRadius: '50%',
          background: STATUS_DOT_COLOR,
          filter: 'blur(6px)',
          transform: 'translate(-50%, -50%)',
          animation: 'statusGlowPulse 3s ease-in-out infinite',
          pointerEvents: 'none'
        }}
      />
      <span
        style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          width: '14px',
          height: '14px',
          borderRadius: '50%',
          background: STATUS_DOT_COLOR,
          transform: 'translate(-50%, -50%)'
        }}
      />
    </span>
  )
}

export default function App() {
  const pointer = useRef(new THREE.Vector3(999, 999, 999))
  const pointerVelocity = useRef({ x: 0, y: 0 })
  const resolveSignal = useRef(0)

  const handleClick = () => {
    resolveSignal.current += 1
    pointerVelocity.current.x = 0
    pointerVelocity.current.y = 0
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: BACKGROUND_COLOR, cursor: 'pointer' }} onClick={handleClick}>
      <Canvas
        camera={{ position: [0, 0, 12], fov: 40 }}
        style={{ background: BACKGROUND_COLOR, width: '100%', height: '100%' }}
        gl={{ antialias: true }}
        dpr={0.8}>
        <ambientLight intensity={0.2} />
        <directionalLight position={[0, 8, 4]} intensity={2} />
        <directionalLight position={[-1, 2, 3]} intensity={1} />
        <Suspense fallback={null}>
          <Word text="TWO SENSE" pointer={pointer} pointerVelocity={pointerVelocity} resolveSignal={resolveSignal} />
        </Suspense>
        <PointerTracker pointer={pointer} pointerVelocity={pointerVelocity} />

        <EffectComposer>
          <Bloom intensity={0.6} luminanceThreshold={0.3} luminanceSmoothing={0.4} mipmapBlur />
          <Noise premultiply opacity={0.6} blendFunction={BlendFunction.ADD} />
          <BrightnessContrast brightness={-0.05} contrast={0.35} />
          <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
        </EffectComposer>
      </Canvas>

      <InkBleedText style={{ ...uiTextStyle, top: '24px', left: '32px' }}>TWOSENSE@ART.COM</InkBleedText>

      <InkBleedText style={{ ...uiTextStyle, top: '24px', right: '32px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <StatusDot />
          OPEN FOR WORK
        </div>
      </InkBleedText>

      <InkBleedText
        style={{
          ...uiTextStyle,
          bottom: '15%',
          left: '50%',
          transform: 'translateX(-50%)',
          width: '600px',
          lineHeight: 1.6
        }}>
        <p style={{ margin: '0 0 18px 0' }}>{'{1}'} A CREATOR-LED STUDIO FOCUSED ON IDEAS, ACCESS, AND EXECUTION.</p>
        <p style={{ margin: 0 }}>{'{2}'} WE CONNECT THE RIGHT PEOPLE AND BUILD WHAT COMES NEXT.</p>
      </InkBleedText>
    </div>
  )
}
