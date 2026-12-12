import { useId, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import paperBoat from '../../resources/object-companions/paper-boat.svg?raw';
import paperPlane from '../../resources/object-companions/paper-plane.svg?raw';
import paperBook from '../../resources/object-companions/paper-book.svg?raw';
import skyCloud from '../../resources/object-companions/sky-cloud.svg?raw';
import skyMoon from '../../resources/object-companions/sky-moon.svg?raw';
import skyStar from '../../resources/object-companions/sky-star.svg?raw';
import deskCup from '../../resources/object-companions/desk-cup.svg?raw';
import deskBell from '../../resources/object-companions/desk-bell.svg?raw';
import deskLetter from '../../resources/object-companions/desk-letter.svg?raw';
import type { ObjectCompanionId } from '../constants/objectCompanions';
import './ObjectCompanion.css';

const artwork: Record<ObjectCompanionId, string> = {
  'paper-boat': paperBoat,
  'paper-plane': paperPlane,
  'paper-book': paperBook,
  'sky-cloud': skyCloud,
  'sky-moon': skyMoon,
  'sky-star': skyStar,
  'desk-cup': deskCup,
  'desk-bell': deskBell,
  'desk-letter': deskLetter,
};

type Gesture = 'rest' | 'observe' | 'act' | 'speak' | 'hold';

const gestures: Partial<Record<string, Gesture>> = {
  listening: 'observe',
  thinking: 'observe',
  inspecting: 'observe',
  previewing: 'observe',
  searching: 'act',
  executing: 'act',
  working: 'act',
  busy: 'act',
  running: 'act',
  tool: 'act',
  handoff: 'act',
  collaborating: 'act',
  delivered: 'act',
  success: 'act',
  done: 'act',
  completed: 'act',
  speaking: 'speak',
  streaming: 'speak',
  waiting: 'hold',
  'awaiting-approval': 'hold',
  'pending-approval': 'hold',
  attention: 'hold',
  needs_attention: 'hold',
  error: 'hold',
  offline: 'hold',
  overnight: 'hold',
};

// Mix the painted facets with the theme's ambient light. Ink faces and translucent
// cast shadows retain their original contrast, including at small sidebar sizes.
function lightMaterial(tag: string) {
  if (tag.includes('stop-opacity=')) return tag;
  return tag.replace(
    /(fill|stop-color)="(#[\da-f]{6})"/i,
    (_, attribute, pigment) =>
      `${attribute}="color-mix(in srgb, ${pigment}, var(--oria-companion-ambient, ${pigment}) var(--oria-companion-ambient-mix, 0%))"`
  );
}

// Only the nine bundled vector originals enter this markup. A second group lets
// the state gesture and pointer turn compose while the contact shadow stays put.
function scopedArtwork(appearance: ObjectCompanionId, instance: string) {
  return {
    __html: artwork[appearance]
      .trim()
      .replace(/>\s+</g, '><')
      .replace(/<(?:stop|path)\b[^>]*>/g, lightMaterial)
      .replaceAll('id="', `id="${instance}-`)
      .replaceAll('url(#', `url(#${instance}-`)
      .replace('<g class="body">', '<g class="object-companion-pose"><g class="body">')
      .replace('</svg>', '</g></svg>'),
  };
}

function gazeStyle(tx: number, ty: number) {
  const clamp = (value: number) => Math.max(-1, Math.min(1, value));
  const x = clamp(tx);
  const y = clamp(ty);
  const pitch = Math.cos(y * 0.35) - y * 0.035;
  return {
    '--object-turn': `matrix(${Math.cos(x * 0.49)}, ${x * 0.055}, ${-x * 0.13}, ${pitch}, ${9 * x}, ${6 * y})`,
    '--object-gaze': `translate(${x * 5}px, ${y * 2.6}px)`,
  };
}

// Only listen on the owning card or empty panel. Nearby portraits and old
// transcript messages never subscribe to pointer movement across the window.
function trackGaze(stage: HTMLSpanElement) {
  const area = stage.closest<HTMLElement>('[data-companion-reach]') ?? stage;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let following = false;
  const reset = () => {
    if (!following) return;
    following = false;
    stage.style.removeProperty('--object-turn');
    stage.style.removeProperty('--object-gaze');
    window.removeEventListener('blur', reset);
  };
  const follow = (event: PointerEvent) => {
    if (event.pointerType === 'touch' || event.isPrimary === false) return;
    if (reducedMotion?.matches || area.closest('.reduce-motion')) {
      reset();
      return;
    }
    const bounds = stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const dx = event.clientX - bounds.left - bounds.width / 2;
    const dy = event.clientY - bounds.top - bounds.height / 2;
    // Preserve direction out to the edges of a large surface without locking
    // both axes at their maximum as soon as the pointer leaves the drawing.
    const radius = area === stage ? bounds.width / 2 : Math.hypot(dx, dy, bounds.width * 0.55);
    const style = gazeStyle(dx / radius, dy / radius);
    for (const [name, value] of Object.entries(style)) stage.style.setProperty(name, value);
    if (!following) window.addEventListener('blur', reset);
    following = true;
  };
  area.addEventListener('pointermove', follow, { passive: true });
  area.addEventListener('pointerdown', follow, { passive: true });
  area.addEventListener('pointerleave', reset);
  area.addEventListener('pointercancel', reset);
  return () => {
    area.removeEventListener('pointermove', follow);
    area.removeEventListener('pointerdown', follow);
    area.removeEventListener('pointerleave', reset);
    area.removeEventListener('pointercancel', reset);
    reset();
  };
}

export function ObjectCompanion({
  appearance,
  state = 'idle',
  interactive = false,
  animated = true,
  externalGaze,
}: {
  appearance: ObjectCompanionId;
  state?: string;
  interactive?: boolean;
  animated?: boolean;
  externalGaze?: { tx: number; ty: number } | null;
}) {
  const instance = useId().replace(/[^\w-]/g, '');
  const markup = useMemo(() => scopedArtwork(appearance, instance), [appearance, instance]);
  const canFollow = interactive && animated && state !== 'offline';
  const stageRef = useRef<HTMLSpanElement>(null);
  const trackPointer = canFollow && !externalGaze;
  useLayoutEffect(() => {
    if (trackPointer && stageRef.current) return trackGaze(stageRef.current);
  }, [trackPointer]);
  return (
    <span
      ref={stageRef}
      className="object-companion"
      data-object-companion={appearance}
      data-pose={gestures[state] ?? 'rest'}
      data-animated={animated}
      data-interactive={canFollow}
      style={
        canFollow && externalGaze
          ? (gazeStyle(externalGaze.tx, externalGaze.ty) as CSSProperties)
          : undefined
      }
      aria-hidden="true"
      dangerouslySetInnerHTML={markup}
    />
  );
}
