export type Point = { x: number; y: number }
export type Gaze = { origin: Point; offset: Point }
export type FaceResult = {
  type: 'result'
  face: { nose: Point; left: Point; right: Point; top: Point; bottom: Point; gaze: Gaze | null } | null
}

function measureEye(points: Point[], aspect: number, indices: number[]) {
  const [left, right, upper, lower, iris] = indices.map(index => points[index])
  if (!left || !right || !upper || !lower || !iris) return null

  const dx = (right.x - left.x) * aspect
  const dy = right.y - left.y
  const width = Math.hypot(dx, dy)
  if (width < .025 || dx < width * .55) return null
  const horizontal = { x: dx / width, y: dy / width }
  const vertical = { x: -horizontal.y, y: horizontal.x }
  const opening = ((lower.x - upper.x) * aspect * vertical.x + (lower.y - upper.y) * vertical.y) / width
  if (opening < .13) return null

  const cornerCenter = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 }
  const lidCenter = { x: (upper.x + lower.x) / 2, y: (upper.y + lower.y) / 2 }
  const irisX = (iris.x - cornerCenter.x) * aspect
  const irisY = iris.y - cornerCenter.y
  const lidY = (lidCenter.x - cornerCenter.x) * aspect * vertical.x + (lidCenter.y - cornerCenter.y) * vertical.y
  const x = (irisX * horizontal.x + irisY * horizontal.y) / width
  const y = (irisX * vertical.x + irisY * vertical.y - lidY * .65) / width
  if (Math.abs(x) > .5 || Math.abs(y) > .35) return null
  return {
    iris,
    // Flip the horizontal component to match the mirrored camera preview.
    offset: { x: -(x * horizontal.x + y * vertical.x), y: x * horizontal.y + y * vertical.y },
  }
}

export function readFace(points: Point[] | undefined, aspect: number): FaceResult {
  if (!points?.[454]) return { type: 'result', face: null }
  const first = measureEye(points, aspect, [33, 133, 159, 145, 468])
  const second = measureEye(points, aspect, [362, 263, 386, 374, 473])
  const gaze = first && second ? {
    origin: { x: (first.iris.x + second.iris.x) / 2, y: (first.iris.y + second.iris.y) / 2 },
    offset: { x: (first.offset.x + second.offset.x) / 2, y: (first.offset.y + second.offset.y) / 2 },
  } : null
  return {
    type: 'result',
    face: { nose: points[1], left: points[234], right: points[454], top: points[10], bottom: points[152], gaze },
  }
}

export function gazeHour(offset: Point, neutral: Point) {
  const x = offset.x - neutral.x
  const y = (offset.y - neutral.y) * 1.65
  if (Math.hypot(x, y) < .041) return null
  return (Math.round(Math.atan2(x, -y) * 6 / Math.PI) + 12) % 12
}
