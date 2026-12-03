import type { FaceLandmarkerResult } from '@mediapipe/tasks-vision'

export type FaceSample = {
  chin: { x: number; y: number }
  leftCheek: { x: number; y: number }
  rightCheek: { x: number; y: number }
  leftEye: { x: number; y: number }
  rightEye: { x: number; y: number }
  nose: { x: number; y: number }
  jawOpen: number
  blink: number
  smile: number
}

export type FaceMessage = { type: 'result'; face: FaceSample | null }

export function readFace(result: FaceLandmarkerResult): FaceMessage {
  const points = result.faceLandmarks[0]
  if (!points) return { type: 'result', face: null }

  const scores = new Map(result.faceBlendshapes[0]?.categories.map(category => [category.categoryName, category.score]) ?? [])
  return {
    type: 'result',
    face: {
      chin: points[152],
      leftCheek: points[234],
      rightCheek: points[454],
      leftEye: points[33],
      rightEye: points[263],
      nose: points[1],
      jawOpen: scores.get('jawOpen') ?? 0,
      blink: Math.min(scores.get('eyeBlinkLeft') ?? 0, scores.get('eyeBlinkRight') ?? 0),
      smile: Math.min(scores.get('mouthSmileLeft') ?? 0, scores.get('mouthSmileRight') ?? 0),
    },
  }
}
