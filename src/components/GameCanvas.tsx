import React, { useEffect, useRef, useCallback } from 'react';
import gameConfig from '../data/gameConfig.json';
import { DifficultyId } from '../utils/storage';
import { soundEngine } from '../utils/sound';

export type GameState = 'TITLE_MENU' | 'PLAYING' | 'PAUSED' | 'GAME_OVER';

interface GameCanvasProps {
  gameState: GameState;
  difficulty: DifficultyId;
  runId: number;
  onScoreChange: (score: number) => void;
  onGameOver: (finalScore: number) => void;
}

interface Pillar {
  x: number;
  width: number;
  baseGapY: number;
  gapY: number;
  gapHeight: number;
  passed: boolean;
  passFlash: number;
  runeSeed: number;
  bobAmplitude: number;
  bobSpeed: number;
  bobPhase: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  kind: 'ember' | 'spark' | 'ring';
}

interface Star {
  x: number;
  y: number;
  r: number;
  twinkleOffset: number;
  speed: number;
}

const ARENA_W = gameConfig.arena.width;
const ARENA_H = gameConfig.arena.height;
const GROUND_H = gameConfig.arena.groundHeight;
const PLAYABLE_H = ARENA_H - GROUND_H;
const BALL_R = gameConfig.arena.fireballRadius;
const BALL_START_X = gameConfig.arena.fireballStartX;
const BALL_START_Y = gameConfig.arena.fireballStartY;

function getActiveTheme(score: number) {
  const themes = gameConfig.runeThemes;
  let chosen = themes[0];
  for (const t of themes) {
    if (score >= t.minScore) {
      chosen = t;
    }
  }
  return chosen;
}

export function getDynamicDifficultyParams(difficulty: DifficultyId, score: number) {
  const preset = gameConfig.difficulties[difficulty];
  // Progressive difficulty scales smoothly from 0 to 1 over 45 points
  const t = Math.min(1, Math.max(0, score / 45));

  const scrollSpeed = preset.scrollSpeed + (preset.maxScrollSpeed - preset.scrollSpeed) * t;
  const gapHeight = preset.gapHeight - (preset.gapHeight - preset.minGapHeight) * t;
  const spawnDistance = preset.spawnDistance - (preset.spawnDistance - preset.minSpawnDistance) * t;
  const gravity = preset.gravity * (1 + 0.14 * t);
  const jumpVelocity = preset.jumpVelocity * (1 + 0.055 * t);
  const movingChance =
    score >= preset.movingStartScore
      ? Math.min(0.82, 0.32 + ((score - preset.movingStartScore) / 35) * 0.5)
      : 0;

  return {
    preset,
    t,
    scrollSpeed,
    gapHeight,
    spawnDistance,
    gravity,
    jumpVelocity,
    movingChance,
  };
}

function circleIntersectsRect(
  cx: number,
  cy: number,
  cr: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): boolean {
  const closestX = Math.max(rx, Math.min(cx, rx + rw));
  const closestY = Math.max(ry, Math.min(cy, ry + rh));
  const dx = cx - closestX;
  const dy = cy - closestY;
  return dx * dx + dy * dy < cr * cr;
}

export const GameCanvas: React.FC<GameCanvasProps> = ({
  gameState,
  difficulty,
  runId,
  onScoreChange,
  onGameOver,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gameStateRef = useRef<GameState>(gameState);
  const difficultyRef = useRef<DifficultyId>(difficulty);
  const onScoreChangeRef = useRef(onScoreChange);
  const onGameOverRef = useRef(onGameOver);

  gameStateRef.current = gameState;
  difficultyRef.current = difficulty;
  onScoreChangeRef.current = onScoreChange;
  onGameOverRef.current = onGameOver;

  const simRef = useRef({
    ballY: BALL_START_Y,
    ballVy: 0,
    score: 0,
    worldOffset: 0,
    towerX: 112,
    castTimer: 0,
    shakeTimer: 0,
    shakeIntensity: 0,
    elapsed: 0,
    pillars: [] as Pillar[],
    particles: [] as Particle[],
    stars: Array.from({ length: 58 }, (_, i) => ({
      x: (i * 173) % ARENA_W,
      y: ((i * 97) % (PLAYABLE_H - 90)) + 16,
      r: i % 3 === 0 ? 1.8 : 1.1,
      twinkleOffset: i * 0.7,
      speed: 6 + (i % 4) * 3,
    })) as Star[],
    hitTriggered: false,
  });

  const spawnEmbers = useCallback((x: number, y: number, count: number, burst = false) => {
    const colors = ['#fef08a', '#fbbf24', '#f97316', '#ef4444'];
    const particles = simRef.current.particles;
    for (let i = 0; i < count; i++) {
      const angle = burst
        ? (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5
        : Math.PI + (Math.random() - 0.5) * 1.1;
      const speed = burst ? 90 + Math.random() * 230 : 40 + Math.random() * 90;
      particles.push({
        x: x + (Math.random() - 0.5) * 8,
        y: y + (Math.random() - 0.5) * 8,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed + (burst ? -20 : (Math.random() - 0.5) * 35),
        life: 0,
        maxLife: burst ? 0.45 + Math.random() * 0.35 : 0.25 + Math.random() * 0.25,
        size: burst ? 2.5 + Math.random() * 4 : 2 + Math.random() * 3,
        color: colors[i % colors.length],
        kind: burst ? 'spark' : 'ember',
      });
    }
  }, []);

  const triggerFlap = useCallback(() => {
    if (gameStateRef.current !== 'PLAYING' || simRef.current.hitTriggered) {
      return;
    }
    const dynamic = getDynamicDifficultyParams(difficultyRef.current, simRef.current.score);
    simRef.current.ballVy = dynamic.jumpVelocity;
    simRef.current.particles.push({
      x: BALL_START_X - 4,
      y: simRef.current.ballY,
      vx: -40,
      vy: 0,
      life: 0,
      maxLife: 0.28,
      size: 14,
      color: '#fbbf24',
      kind: 'ring',
    });
    spawnEmbers(BALL_START_X - 8, simRef.current.ballY + 4, 6, false);
    soundEngine.playCast();
  }, [spawnEmbers]);

  useEffect(() => {
    const sim = simRef.current;
    if (gameState === 'TITLE_MENU') {
      sim.ballY = BALL_START_Y;
      sim.ballVy = 0;
      sim.score = 0;
      sim.worldOffset = 0;
      sim.towerX = 112;
      sim.castTimer = 0;
      sim.shakeTimer = 0;
      sim.pillars = [];
      sim.particles = [];
      sim.hitTriggered = false;
    } else if (gameState === 'PLAYING' && runId > 0) {
      const dynamic = getDynamicDifficultyParams(difficultyRef.current, 0);
      sim.ballY = BALL_START_Y;
      sim.ballVy = dynamic.jumpVelocity * 0.72;
      sim.score = 0;
      sim.worldOffset = 0;
      sim.towerX = 112;
      sim.castTimer = 0.55;
      sim.shakeTimer = 0;
      sim.pillars = [];
      sim.particles = [];
      sim.hitTriggered = false;

      const minGapY = 100 + dynamic.gapHeight / 2;
      const maxGapY = PLAYABLE_H - 95 - dynamic.gapHeight / 2;
      const firstGapY = minGapY + Math.random() * (maxGapY - minGapY);
      sim.pillars.push({
        x: 680,
        width: dynamic.preset.pillarWidth,
        baseGapY: firstGapY,
        gapY: firstGapY,
        gapHeight: dynamic.gapHeight,
        passed: false,
        passFlash: 0,
        runeSeed: Math.floor(Math.random() * 100),
        bobAmplitude: 0,
        bobSpeed: 0,
        bobPhase: 0,
      });

      sim.particles.push({
        x: BALL_START_X - 18,
        y: BALL_START_Y,
        vx: -20,
        vy: 0,
        life: 0,
        maxLife: 0.35,
        size: 18,
        color: '#fde047',
        kind: 'ring',
      });
      spawnEmbers(BALL_START_X - 10, BALL_START_Y, 12, true);
      soundEngine.playLaunch();
      onScoreChangeRef.current(0);
    }
  }, [gameState, runId, spawnEmbers]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
        if (gameStateRef.current === 'PLAYING') {
          e.preventDefault();
          triggerFlap();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [triggerFlap]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTime = performance.now();

    const syncResolution = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = ARENA_W * dpr;
      const targetH = ARENA_H * dpr;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const drawWizard = (x: number, y: number, time: number, castProgress: number) => {
      ctx.save();
      ctx.translate(x, y);

      const towerGrad = ctx.createLinearGradient(-46, 20, 46, 240);
      towerGrad.addColorStop(0, '#334155');
      towerGrad.addColorStop(1, '#0f172a');
      ctx.fillStyle = towerGrad;
      ctx.beginPath();
      ctx.roundRect(-48, 22, 96, 240, 4);
      ctx.fill();

      ctx.fillStyle = '#475569';
      ctx.fillRect(-52, 12, 24, 14);
      ctx.fillRect(-12, 12, 24, 14);
      ctx.fillRect(28, 12, 24, 14);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(-48, 22, 96, 240);

      ctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 74, 14, 0, Math.PI * 2);
      ctx.moveTo(0, 56);
      ctx.lineTo(0, 92);
      ctx.moveTo(-12, 74);
      ctx.lineTo(12, 74);
      ctx.stroke();

      const bob = Math.sin(time * 2.8) * 2.2;
      ctx.translate(0, bob);

      ctx.fillStyle = '#1e1b4b';
      ctx.beginPath();
      ctx.moveTo(-8, -30);
      ctx.quadraticCurveTo(-34 - Math.sin(time * 5) * 4, -8, -28, 14);
      ctx.lineTo(10, 14);
      ctx.closePath();
      ctx.fill();

      const robeGrad = ctx.createLinearGradient(-14, -34, 14, 14);
      robeGrad.addColorStop(0, '#312e81');
      robeGrad.addColorStop(1, '#1e1b4b');
      ctx.fillStyle = robeGrad;
      ctx.beginPath();
      ctx.moveTo(-14, 14);
      ctx.lineTo(-10, -28);
      ctx.lineTo(10, -28);
      ctx.lineTo(16, 14);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-10, -4);
      ctx.lineTo(12, -4);
      ctx.stroke();

      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.arc(2, -38, 10, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#cbd5e1';
      ctx.beginPath();
      ctx.moveTo(-3, -34);
      ctx.quadraticCurveTo(6, -16, 12, -18);
      ctx.quadraticCurveTo(10, -30, 8, -34);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(6, -39, 1.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#312e81';
      ctx.beginPath();
      ctx.moveTo(-15, -43);
      ctx.lineTo(19, -43);
      ctx.lineTo(4, -52);
      ctx.lineTo(-4, -74);
      ctx.lineTo(-9, -50);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(-10, -45);
      ctx.lineTo(12, -45);
      ctx.stroke();

      const thrustAngle = castProgress > 0 ? Math.sin(castProgress * Math.PI) * 0.42 : 0;
      ctx.save();
      ctx.translate(10, -24);
      ctx.rotate(0.28 + thrustAngle);

      ctx.strokeStyle = '#78350f';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-8, 28);
      ctx.lineTo(26, -36);
      ctx.stroke();

      const tipX = 28;
      const tipY = -40;
      const glowRadius = castProgress > 0 ? 22 : 14;
      const orbGlow = ctx.createRadialGradient(tipX, tipY, 2, tipX, tipY, glowRadius);
      orbGlow.addColorStop(0, 'rgba(254, 240, 138, 0.95)');
      orbGlow.addColorStop(0.5, 'rgba(249, 115, 22, 0.55)');
      orbGlow.addColorStop(1, 'rgba(249, 115, 22, 0)');
      ctx.fillStyle = orbGlow;
      ctx.beginPath();
      ctx.arc(tipX, tipY, glowRadius, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(tipX, tipY, 4.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
      ctx.restore();
    };

    const drawFireball = (x: number, y: number, vy: number, speed: number, time: number) => {
      const angle = Math.max(-0.55, Math.min(0.65, Math.atan2(vy, speed * 0.85)));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);

      const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, BALL_R * 2.5);
      glow.addColorStop(0, 'rgba(254, 240, 138, 0.55)');
      glow.addColorStop(0.45, 'rgba(249, 115, 22, 0.28)');
      glow.addColorStop(1, 'rgba(239, 68, 68, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, BALL_R * 2.5, 0, Math.PI * 2);
      ctx.fill();

      const flicker1 = Math.sin(time * 24) * 4;
      const flicker2 = Math.cos(time * 19) * 3;
      const tailGrad = ctx.createLinearGradient(-BALL_R * 2.6, 0, BALL_R, 0);
      tailGrad.addColorStop(0, 'rgba(239, 68, 68, 0.05)');
      tailGrad.addColorStop(0.45, '#ea580c');
      tailGrad.addColorStop(1, '#fbbf24');

      ctx.fillStyle = tailGrad;
      ctx.beginPath();
      ctx.moveTo(4, -BALL_R * 0.95);
      ctx.quadraticCurveTo(-BALL_R * 1.4, -BALL_R * 1.05 + flicker2, -BALL_R * 2.55 + flicker1, 0);
      ctx.quadraticCurveTo(-BALL_R * 1.4, BALL_R * 1.05 - flicker2, 4, BALL_R * 0.95);
      ctx.arc(0, 0, BALL_R * 0.95, Math.PI * 0.5, -Math.PI * 0.5, true);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#fb923c';
      ctx.beginPath();
      ctx.arc(0, 0, BALL_R * 0.92, 0, Math.PI * 2);
      ctx.fill();

      const coreGrad = ctx.createRadialGradient(2, -1, 1, 0, 0, BALL_R * 0.75);
      coreGrad.addColorStop(0, '#ffffff');
      coreGrad.addColorStop(0.55, '#fef08a');
      coreGrad.addColorStop(1, '#f59e0b');
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(2, 0, BALL_R * 0.72, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    };

    const drawPillar = (
      pillar: Pillar,
      theme: ReturnType<typeof getActiveTheme>,
      time: number
    ) => {
      const topH = Math.max(0, pillar.gapY - pillar.gapHeight / 2);
      const bottomY = pillar.gapY + pillar.gapHeight / 2;
      const bottomH = Math.max(0, PLAYABLE_H - bottomY);
      const capH = 22;
      const isMoving = pillar.bobAmplitude > 0;

      const drawColumn = (x: number, y: number, w: number, h: number, isTop: boolean) => {
        if (h <= 0) return;

        const grad = ctx.createLinearGradient(x, 0, x + w, 0);
        grad.addColorStop(0, theme.stoneBottom);
        grad.addColorStop(0.35, theme.stoneTop);
        grad.addColorStop(0.85, theme.stoneTop);
        grad.addColorStop(1, theme.stoneBottom);

        ctx.fillStyle = grad;
        ctx.fillRect(x, y, w, h);

        ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
        ctx.fillRect(x + 2, y, 4, h);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
        ctx.fillRect(x + w - 5, y, 5, h);

        const runeAlpha =
          0.35 + pillar.passFlash * 0.55 + Math.sin(time * 3 + pillar.runeSeed) * 0.1;
        ctx.strokeStyle = isMoving ? '#fbbf24' : theme.runeGlow;
        ctx.globalAlpha = Math.min(1, Math.max(0.15, runeAlpha));
        ctx.lineWidth = 1.6;

        const step = 46;
        const startRuneY = isTop ? y + 18 : y + capH + 18;
        const endRuneY = isTop ? y + h - capH - 18 : y + h - 18;
        for (let ry = startRuneY; ry < endRuneY; ry += step) {
          const cx = x + w / 2;
          ctx.beginPath();
          ctx.moveTo(cx, ry - 9);
          ctx.lineTo(cx + 8, ry);
          ctx.lineTo(cx, ry + 9);
          ctx.lineTo(cx - 8, ry);
          ctx.closePath();
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(cx, ry - 4);
          ctx.lineTo(cx, ry + 4);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        const capY = isTop ? y + h - capH : y;
        const capX = x - 5;
        const capW = w + 10;

        ctx.fillStyle = '#334155';
        ctx.beginPath();
        ctx.roundRect(capX, capY, capW, capH, 4);
        ctx.fill();

        ctx.strokeStyle = isMoving ? 'rgba(251, 191, 36, 0.4)' : 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.strokeRect(capX + 0.5, capY + 0.5, capW - 1, capH - 1);

        const edgeY = isTop ? capY + capH - 4 : capY + 1;
        ctx.fillStyle = pillar.passFlash > 0.05 ? '#fef08a' : isMoving ? '#fbbf24' : theme.crystal;
        ctx.globalAlpha = 0.78 + pillar.passFlash * 0.22;
        ctx.fillRect(capX + 6, edgeY, capW - 12, 3);
        ctx.globalAlpha = 1;

        // Subtle levitation chevron mark on moving pillars so players read motion cleanly
        if (isMoving) {
          const midX = capX + capW / 2;
          const midY = capY + capH / 2;
          ctx.strokeStyle = 'rgba(254, 240, 138, 0.8)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(midX - 5, midY + 2);
          ctx.lineTo(midX, midY - 3);
          ctx.lineTo(midX + 5, midY + 2);
          ctx.stroke();
        }
      };

      drawColumn(pillar.x, 0, pillar.width, topH, true);
      drawColumn(pillar.x, bottomY, pillar.width, bottomH, false);
    };

    const stepAndRender = (now: number) => {
      const rawDt = (now - lastTime) / 1000;
      lastTime = now;
      const dt = Math.min(rawDt, 0.05);

      syncResolution();

      const sim = simRef.current;
      const state = gameStateRef.current;
      const dynamic = getDynamicDifficultyParams(difficultyRef.current, sim.score);

      if (state !== 'PAUSED') {
        sim.elapsed += dt;
      }

      if (state === 'PLAYING' && !sim.hitTriggered) {
        sim.worldOffset += dynamic.scrollSpeed * dt;
        sim.towerX -= dynamic.scrollSpeed * dt;
        if (sim.castTimer > 0) {
          sim.castTimer = Math.max(0, sim.castTimer - dt);
        }

        sim.ballVy += dynamic.gravity * dt;
        sim.ballY += sim.ballVy * dt;

        if (sim.ballY - BALL_R < 4) {
          sim.ballY = BALL_R + 4;
          if (sim.ballVy < 0) sim.ballVy = 0;
        }

        if (Math.random() < 0.55) {
          spawnEmbers(BALL_START_X - 10, sim.ballY, 1, false);
        }

        // Spawn next pillar using dynamic gapHeight, spawnDistance & moving chance
        const lastPillar = sim.pillars[sim.pillars.length - 1];
        if (!lastPillar || ARENA_W - lastPillar.x >= dynamic.spawnDistance) {
          const gapH = dynamic.gapHeight;
          const minGapY = 86 + gapH / 2;
          const maxGapY = PLAYABLE_H - 86 - gapH / 2;
          const prevGapY = lastPillar ? lastPillar.baseGapY : PLAYABLE_H / 2;
          const maxDelta = 175;
          const clampedMin = Math.max(minGapY, prevGapY - maxDelta);
          const clampedMax = Math.min(maxGapY, prevGapY + maxDelta);
          const baseGapY = clampedMin + Math.random() * (clampedMax - clampedMin);

          const shouldMove = Math.random() < dynamic.movingChance;
          const maxSafeBob = Math.max(0, Math.min(baseGapY - minGapY, maxGapY - baseGapY) - 4);
          const bobAmplitude = shouldMove
            ? Math.min(maxSafeBob, 18 + dynamic.t * 20)
            : 0;
          const bobSpeed = shouldMove ? 1.45 + dynamic.t * 0.9 : 0;

          sim.pillars.push({
            x: ARENA_W + 24,
            width: dynamic.preset.pillarWidth,
            baseGapY,
            gapY: baseGapY,
            gapHeight: gapH,
            passed: false,
            passFlash: 0,
            runeSeed: Math.floor(Math.random() * 100),
            bobAmplitude,
            bobSpeed,
            bobPhase: Math.random() * Math.PI * 2,
          });
        }

        const hitRadius = BALL_R - 2.5;
        for (let i = sim.pillars.length - 1; i >= 0; i--) {
          const p = sim.pillars[i];
          p.x -= dynamic.scrollSpeed * dt;

          if (p.bobAmplitude > 0) {
            p.gapY =
              p.baseGapY +
              Math.sin(sim.elapsed * p.bobSpeed + p.bobPhase) * p.bobAmplitude;
          }

          if (p.passFlash > 0) {
            p.passFlash = Math.max(0, p.passFlash - dt * 2.4);
          }

          if (!p.passed && p.x + p.width / 2 < BALL_START_X) {
            p.passed = true;
            p.passFlash = 1;
            sim.score += 1;
            soundEngine.playScore();
            onScoreChangeRef.current(sim.score);
          }

          const topH = Math.max(0, p.gapY - p.gapHeight / 2);
          const bottomY = p.gapY + p.gapHeight / 2;
          const bottomH = Math.max(0, PLAYABLE_H - bottomY);

          const hitTop = circleIntersectsRect(
            BALL_START_X,
            sim.ballY,
            hitRadius,
            p.x,
            0,
            p.width,
            topH
          );
          const hitBottom = circleIntersectsRect(
            BALL_START_X,
            sim.ballY,
            hitRadius,
            p.x,
            bottomY,
            p.width,
            bottomH
          );

          if (hitTop || hitBottom) {
            sim.hitTriggered = true;
            sim.shakeTimer = 0.28;
            sim.shakeIntensity = 9;
            spawnEmbers(BALL_START_X, sim.ballY, 26, true);
            soundEngine.playHit();
            onGameOverRef.current(sim.score);
            break;
          }

          if (p.x + p.width < -30) {
            sim.pillars.splice(i, 1);
          }
        }

        if (!sim.hitTriggered && sim.ballY + hitRadius >= PLAYABLE_H) {
          sim.ballY = PLAYABLE_H - hitRadius;
          sim.hitTriggered = true;
          sim.shakeTimer = 0.28;
          sim.shakeIntensity = 9;
          spawnEmbers(BALL_START_X, sim.ballY, 24, true);
          soundEngine.playHit();
          onGameOverRef.current(sim.score);
        }
      } else if (state === 'TITLE_MENU') {
        sim.worldOffset += 28 * dt;
        sim.ballY = BALL_START_Y + Math.sin(sim.elapsed * 3.1) * 9;
        if (Math.random() < 0.28) {
          spawnEmbers(BALL_START_X - 8, sim.ballY, 1, false);
        }
      }

      if (state !== 'PAUSED') {
        for (let i = sim.particles.length - 1; i >= 0; i--) {
          const pt = sim.particles[i];
          pt.life += dt;
          if (pt.life >= pt.maxLife) {
            sim.particles.splice(i, 1);
            continue;
          }
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          if (pt.kind === 'spark') {
            pt.vy += 320 * dt;
          }
        }
        if (sim.shakeTimer > 0) {
          sim.shakeTimer = Math.max(0, sim.shakeTimer - dt);
        }
      }

      ctx.save();
      if (sim.shakeTimer > 0) {
        const mag = sim.shakeIntensity * (sim.shakeTimer / 0.28);
        ctx.translate((Math.random() - 0.5) * mag, (Math.random() - 0.5) * mag);
      }

      const skyGrad = ctx.createLinearGradient(0, 0, 0, PLAYABLE_H);
      skyGrad.addColorStop(0, '#070b19');
      skyGrad.addColorStop(0.55, '#0f172a');
      skyGrad.addColorStop(1, '#18223d');
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, ARENA_W, PLAYABLE_H);

      for (const s of sim.stars) {
        const sx = (((s.x - sim.worldOffset * (s.speed / 120)) % ARENA_W) + ARENA_W) % ARENA_W;
        const alpha = 0.35 + 0.45 * Math.sin(sim.elapsed * 2.2 + s.twinkleOffset);
        ctx.fillStyle = `rgba(226, 232, 240, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(sx, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      const moonX = 770;
      const moonY = 92;
      const moonAura = ctx.createRadialGradient(moonX, moonY, 16, moonX, moonY, 90);
      moonAura.addColorStop(0, 'rgba(254, 249, 195, 0.16)');
      moonAura.addColorStop(1, 'rgba(254, 249, 195, 0)');
      ctx.fillStyle = moonAura;
      ctx.beginPath();
      ctx.arc(moonX, moonY, 90, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#fef3c7';
      ctx.beginPath();
      ctx.arc(moonX, moonY, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0c1324';
      ctx.beginPath();
      ctx.arc(moonX + 10, moonY - 5, 24, 0, Math.PI * 2);
      ctx.fill();

      const spireOffset = (sim.worldOffset * 0.18) % 240;
      ctx.fillStyle = '#111a30';
      for (let x = -spireOffset - 240; x < ARENA_W + 240; x += 240) {
        ctx.beginPath();
        ctx.moveTo(x, PLAYABLE_H);
        ctx.lineTo(x, PLAYABLE_H - 90);
        ctx.lineTo(x + 28, PLAYABLE_H - 138);
        ctx.lineTo(x + 56, PLAYABLE_H - 90);
        ctx.lineTo(x + 92, PLAYABLE_H - 90);
        ctx.lineTo(x + 115, PLAYABLE_H - 165);
        ctx.lineTo(x + 138, PLAYABLE_H - 90);
        ctx.lineTo(x + 195, PLAYABLE_H - 115);
        ctx.lineTo(x + 240, PLAYABLE_H - 72);
        ctx.lineTo(x + 240, PLAYABLE_H);
        ctx.closePath();
        ctx.fill();
      }

      const ridgeOffset = (sim.worldOffset * 0.35) % 180;
      ctx.fillStyle = '#0d1526';
      for (let x = -ridgeOffset - 180; x < ARENA_W + 180; x += 180) {
        ctx.beginPath();
        ctx.moveTo(x, PLAYABLE_H);
        ctx.quadraticCurveTo(x + 45, PLAYABLE_H - 58, x + 90, PLAYABLE_H - 28);
        ctx.quadraticCurveTo(x + 135, PLAYABLE_H - 64, x + 180, PLAYABLE_H);
        ctx.closePath();
        ctx.fill();
      }

      if (sim.towerX > -120) {
        const castProgress = sim.castTimer > 0 ? sim.castTimer / 0.55 : 0;
        drawWizard(sim.towerX, 275, sim.elapsed, castProgress);
      }

      const theme = getActiveTheme(sim.score);
      for (const pillar of sim.pillars) {
        drawPillar(pillar, theme, sim.elapsed);
      }

      for (const pt of sim.particles) {
        const progress = pt.life / pt.maxLife;
        const alpha = Math.max(0, 1 - progress);
        if (pt.kind === 'ring') {
          ctx.strokeStyle = pt.color;
          ctx.globalAlpha = alpha * 0.7;
          ctx.lineWidth = 2.5 * (1 - progress * 0.5);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.size + progress * 24, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
        } else {
          ctx.fillStyle = pt.color;
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.size * (1 - progress * 0.45), 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }

      if (!sim.hitTriggered) {
        drawFireball(BALL_START_X, sim.ballY, sim.ballVy, dynamic.scrollSpeed, sim.elapsed);
      } else {
        ctx.fillStyle = 'rgba(249, 115, 22, 0.35)';
        ctx.beginPath();
        ctx.arc(BALL_START_X, sim.ballY, BALL_R * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }

      const groundGrad = ctx.createLinearGradient(0, PLAYABLE_H, 0, ARENA_H);
      groundGrad.addColorStop(0, '#1e293b');
      groundGrad.addColorStop(0.25, '#0f172a');
      groundGrad.addColorStop(1, '#070b16');
      ctx.fillStyle = groundGrad;
      ctx.fillRect(0, PLAYABLE_H, ARENA_W, GROUND_H);

      ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
      ctx.fillRect(0, PLAYABLE_H, ARENA_W, 2);

      const tileW = 48;
      const groundShift = sim.worldOffset % tileW;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = 1.5;
      for (let gx = -groundShift; gx < ARENA_W + tileW; gx += tileW) {
        ctx.beginPath();
        ctx.moveTo(gx, PLAYABLE_H + 2);
        ctx.lineTo(gx - 12, ARENA_H);
        ctx.stroke();
      }

      ctx.restore();
      rafId = requestAnimationFrame(stepAndRender);
    };

    rafId = requestAnimationFrame(stepAndRender);
    return () => cancelAnimationFrame(rafId);
  }, [spawnEmbers]);

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={(e) => {
        if (gameStateRef.current === 'PLAYING') {
          e.preventDefault();
          triggerFlap();
        }
      }}
      className="block h-full w-full touch-none select-none cursor-pointer"
      aria-label="Arena do jogo Chama do Mago"
    />
  );
};
