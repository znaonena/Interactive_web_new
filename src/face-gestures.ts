export type FaceWord = 'FACE' | 'SMILE' | 'NO'

const SHAKE_YAW = 9
const MAX_TURN_GAP_MS = 1100
const MIN_SHAKE_MS = 2000
const NO_HOLD_MS = 1100

export class FaceGestures {
  private smiling = false
  private side = 0
  private startedAt = 0
  private lastTurnAt = -Infinity
  private turns = 0
  private noUntil = 0

  update(smileScore: number, yaw: number, now: number): FaceWord {
    this.smiling = smileScore >= (this.smiling ? .28 : .42)

    if (now - this.lastTurnAt > MAX_TURN_GAP_MS) {
      this.side = 0
      this.turns = 0
    }

    const side = yaw >= SHAKE_YAW ? 1 : yaw <= -SHAKE_YAW ? -1 : 0
    if (side && side !== this.side) {
      if (this.side === 0) {
        this.startedAt = now
        this.turns = 0
      } else {
        this.turns++
      }
      this.side = side
      this.lastTurnAt = now

      if ((this.turns >= 3 && now - this.startedAt >= MIN_SHAKE_MS) || this.noUntil > now) {
        this.noUntil = now + NO_HOLD_MS
      }
    }

    return this.current(now)
  }

  current(now: number): FaceWord {
    return this.noUntil > now ? 'NO' : this.smiling ? 'SMILE' : 'FACE'
  }

  reset() {
    this.smiling = false
    this.side = 0
    this.startedAt = 0
    this.turns = 0
    this.lastTurnAt = -Infinity
    this.noUntil = 0
  }
}
