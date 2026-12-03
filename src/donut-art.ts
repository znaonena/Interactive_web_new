export const DONUT_SIZE = 320
export const DONUT_OUTER = 148
export const DONUT_INNER = 68
export const BITE_SECTORS = 12

type Flavor = { name: string; dough: string; edge: string; icing: string; light: string; sprinkle: string[]; decoration: 'sprinkle' | 'drizzle' | 'dust' }

export const FLAVORS: Flavor[] = [
  { name: '딸기 스프링클', dough: '#d79a55', edge: '#9d622f', icing: '#ef6f9e', light: '#ffc2d4', sprinkle: ['#fff2a2', '#8ce3d0', '#f9f7ee', '#ae7de0'], decoration: 'sprinkle' },
  { name: '초콜릿 드리즐', dough: '#b77a43', edge: '#76421f', icing: '#593225', light: '#a66a4a', sprinkle: ['#fff0d0', '#eac89a'], decoration: 'drizzle' },
  { name: '말차 크런치', dough: '#d2a068', edge: '#8a6537', icing: '#74a356', light: '#c4dd93', sprinkle: ['#e6da9f', '#284d35', '#fff7cb'], decoration: 'sprinkle' },
  { name: '블루베리 슈가', dough: '#c58c59', edge: '#87512f', icing: '#7c69bd', light: '#c6b4ef', sprinkle: ['#f6e9ff', '#a9d7f0'], decoration: 'dust' },
  { name: '바닐라 글레이즈', dough: '#dfa765', edge: '#9e612e', icing: '#f7e6bc', light: '#fff9e7', sprinkle: ['#c3844f', '#fffdf2'], decoration: 'drizzle' },
]

function ring(ctx: CanvasRenderingContext2D, outer: number, inner: number) {
  ctx.beginPath()
  ctx.arc(160, 160, outer, 0, Math.PI * 2)
  ctx.arc(160, 160, inner, 0, Math.PI * 2, true)
  ctx.closePath()
}

function random(seed: number) {
  let value = seed >>> 0
  return () => {
    value = (value * 1664525 + 1013904223) >>> 0
    return value / 4294967296
  }
}

export function makeDonutSprite(flavorIndex: number): HTMLCanvasElement {
  const flavor = FLAVORS[flavorIndex]
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = DONUT_SIZE
  const ctx = canvas.getContext('2d')!
  const rand = random(211 + flavorIndex * 97)

  ctx.save()
  ctx.shadowColor = 'rgba(42,19,8,.38)'
  ctx.shadowBlur = 15
  ctx.shadowOffsetY = 7
  const dough = ctx.createRadialGradient(130, 112, DONUT_INNER, 160, 160, DONUT_OUTER)
  dough.addColorStop(0, '#f6c889')
  dough.addColorStop(.68, flavor.dough)
  dough.addColorStop(1, flavor.edge)
  ring(ctx, DONUT_OUTER, DONUT_INNER)
  ctx.fillStyle = dough
  ctx.fill('evenodd')
  ctx.restore()

  ctx.save()
  ctx.strokeStyle = 'rgba(90,43,19,.32)'
  ctx.lineWidth = 7
  ctx.beginPath()
  ctx.arc(160, 160, DONUT_INNER + 3, 0, Math.PI * 2)
  ctx.stroke()
  ctx.beginPath()
  const steps = 96
  for (let i = 0; i <= steps; i++) {
    const a = i * Math.PI * 2 / steps
    const r = 125 + Math.sin(a * 9 + flavorIndex) * 4 + Math.sin(a * 17) * 2
    const x = 160 + Math.cos(a) * r, y = 160 + Math.sin(a) * r
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  for (let i = steps; i >= 0; i--) {
    const a = i * Math.PI * 2 / steps
    const r = 79 + Math.sin(a * 11 + flavorIndex) * 3
    ctx.lineTo(160 + Math.cos(a) * r, 160 + Math.sin(a) * r)
  }
  ctx.closePath()
  const icing = ctx.createLinearGradient(80, 55, 245, 260)
  icing.addColorStop(0, flavor.light)
  icing.addColorStop(.53, flavor.icing)
  icing.addColorStop(1, flavor.icing)
  ctx.fillStyle = icing
  ctx.fill('evenodd')
  ctx.restore()

  ctx.save()
  ring(ctx, 125, 81)
  ctx.clip('evenodd')
  if (flavor.decoration === 'drizzle') {
    ctx.strokeStyle = flavor.sprinkle[0]
    ctx.lineWidth = 7
    ctx.lineCap = 'round'
    for (let i = -2; i <= 2; i++) {
      const y = 70 + i * 47
      ctx.beginPath()
      ctx.moveTo(35, y)
      ctx.bezierCurveTo(95, y + 32, 140, y - 28, 205, y + 10)
      ctx.bezierCurveTo(245, y + 38, 275, y - 12, 315, y + 6)
      ctx.stroke()
    }
  } else {
    const count = flavor.decoration === 'dust' ? 150 : 80
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2
      const r = 86 + rand() * 35
      const x = 160 + Math.cos(a) * r, y = 160 + Math.sin(a) * r
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(rand() * Math.PI)
      ctx.fillStyle = flavor.sprinkle[Math.floor(rand() * flavor.sprinkle.length)]
      if (flavor.decoration === 'dust') {
        ctx.beginPath()
        ctx.arc(0, 0, 1 + rand() * 2, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.fillRect(-5, -1.5, 10, 3)
      }
      ctx.restore()
    }
  }
  ctx.restore()

  ctx.save()
  ctx.strokeStyle = 'rgba(255,255,255,.24)'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.arc(160, 160, 113, 3.5, 5.3)
  ctx.stroke()
  ctx.restore()
  ctx.globalCompositeOperation = 'destination-out'
  ctx.beginPath()
  ctx.arc(160, 160, DONUT_INNER - 1, 0, Math.PI * 2)
  ctx.fill()
  ctx.globalCompositeOperation = 'source-over'
  return canvas
}

export function makeEatenSprite(base: HTMLCanvasElement, bites: Float32Array): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = DONUT_SIZE
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(base, 0, 0)
  ctx.globalCompositeOperation = 'destination-out'
  for (let sector = 0; sector < BITE_SECTORS; sector++) {
    const depth = bites[sector]
    if (depth <= 0) continue
    const start = sector * Math.PI * 2 / BITE_SECTORS - Math.PI / BITE_SECTORS
    const end = start + Math.PI * 2 / BITE_SECTORS
    ctx.beginPath()
    ctx.moveTo(160, 160)
    ctx.arc(160, 160, DONUT_INNER + depth * (DONUT_OUTER - DONUT_INNER + 12), start, end)
    ctx.closePath()
    ctx.fill()
  }
  ctx.globalCompositeOperation = 'source-over'
  return canvas
}
