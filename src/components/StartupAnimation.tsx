import { useCallback, useEffect, useRef, useState } from 'react';
import logoUrl from '../assets/yuyi-icon.png';
import './StartupAnimation.css';

const SPARKS = [
  { x: 18, y: 69, delay: 0.1, size: 2 }, { x: 28, y: 43, delay: 0.3, size: 3 },
  { x: 39, y: 81, delay: 0.05, size: 2 }, { x: 53, y: 26, delay: 0.5, size: 2 },
  { x: 65, y: 72, delay: 0.2, size: 3 }, { x: 77, y: 49, delay: 0.4, size: 2 },
  { x: 84, y: 78, delay: 0.15, size: 2 }, { x: 45, y: 57, delay: 0.6, size: 2 },
];

/** 每次启动只播放一次。页面在动画后面并行准备，异常或跳过都不会卡住入口。 */
export function StartupAnimation({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const [minimumElapsed, setMinimumElapsed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const reduced = useRef(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const done = useRef(onDone);
  done.current = onDone;
  const finish = useCallback(() => setLeaving(true), []);

  useEffect(() => {
    const minimum = window.setTimeout(() => setMinimumElapsed(true), reduced.current ? 0 : 1150);
    const fallback = window.setTimeout(finish, 3500);
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    };
    window.addEventListener('keydown', key, true);
    return () => {
      clearTimeout(minimum);
      clearTimeout(fallback);
      window.removeEventListener('keydown', key, true);
    };
  }, [finish]);

  useEffect(() => { if (ready && minimumElapsed) finish(); }, [ready, minimumElapsed, finish]);
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => done.current(), reduced.current ? 90 : 280);
    return () => clearTimeout(timer);
  }, [leaving]);

  return (
    <div className={`startup-screen${leaving ? ' startup-leaving' : ''}`} data-testid="startup-animation">
      <div className="startup-grid" aria-hidden="true" />
      <div className="startup-ambient" aria-hidden="true" />
      <button className="startup-skip no-drag" type="button" onClick={finish} aria-label="跳过启动动画">
        跳过 <span>Esc</span>
      </button>
      <div className="startup-center">
        <div className="startup-emblem" aria-hidden="true">
          <div className="startup-orbit startup-orbit-one" />
          <div className="startup-orbit startup-orbit-two" />
          <div className="startup-floor" />
          <div className="startup-sparks">
            {SPARKS.map((spark, i) => <i key={i} style={{ left: `${spark.x}%`, top: `${spark.y}%`,
              width: spark.size, height: spark.size, animationDelay: `${spark.delay}s` }} />)}
          </div>
          <img className="startup-glow" src={logoUrl} alt="" draggable={false} />
          <div className="startup-flame">
            <img className="startup-logo" src={logoUrl} alt="" draggable={false} fetchPriority="high" />
            <img className="startup-light" src={logoUrl} alt="" draggable={false} />
          </div>
        </div>
        <div className="startup-wordmark">羽弈</div>
        <div className="startup-tagline">让灵感，自由生长</div>
        <div className="startup-state" role="status" aria-live="polite">
          <span className="startup-state-dot" aria-hidden="true" />
          {ready ? '画布已就绪' : '正在准备画布'}
        </div>
      </div>
      <div className="startup-signature" aria-hidden="true"><span />灵感，始于一束微光<span /></div>
    </div>
  );
}
