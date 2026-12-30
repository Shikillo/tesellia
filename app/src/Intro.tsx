// The opening: a box drawn line by line from its corners (like the menu), "Tesellia" typed in the
// middle in Scientifica italic, then the box folds away. Any key or click skips it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import gsap from 'gsap';

const WORD = 'Tesellia';

export function Intro({ onDone }: { onDone(): void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState(0);
  const tl = useRef<gsap.core.Timeline | null>(null);
  const done = useRef(false);
  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone();
  };

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const q = (s: string) => root.querySelectorAll(s);
    const counter = { n: 0 };
    const t = gsap
      .timeline({ onComplete: finish })
      // the box: each side grows out of a corner
      .fromTo(q('.nier-line.top, .nier-line.bottom'), { scaleX: 0 }, { scaleX: 1, duration: 0.5, ease: 'power2.inOut' }, 0.15)
      .fromTo(q('.nier-line.left, .nier-line.right'), { scaleY: 0 }, { scaleY: 1, duration: 0.5, ease: 'power2.inOut' }, 0.15)
      // the name is typed letter by letter
      .to(counter, { n: WORD.length, duration: WORD.length * 0.085, ease: `steps(${WORD.length})`, onUpdate: () => setTyped(Math.round(counter.n)) }, 0.75)
      .to({}, { duration: 0.6 })
      // fold away: the word fades, the lines retract into their corners, then the screen clears
      .to(q('.intro-word'), { opacity: 0, duration: 0.2 })
      .to(q('.nier-line.top, .nier-line.bottom'), { scaleX: 0, duration: 0.4, ease: 'power2.inOut' }, '<0.1')
      .to(q('.nier-line.left, .nier-line.right'), { scaleY: 0, duration: 0.4, ease: 'power2.inOut' }, '<')
      .to(root, { opacity: 0, duration: 0.3 });
    tl.current = t;
    return () => {
      t.kill();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // any key or click: skip to the end
  useEffect(() => {
    const skip = () => {
      const t = tl.current;
      if (t && t.progress() < 0.75) t.timeScale(4);
    };
    window.addEventListener('keydown', skip, true);
    window.addEventListener('pointerdown', skip, true);
    return () => {
      window.removeEventListener('keydown', skip, true);
      window.removeEventListener('pointerdown', skip, true);
    };
  }, []);

  return (
    <div className="intro" ref={rootRef}>
      <div className="intro-box">
        <span className="nier-line top" />
        <span className="nier-line right" />
        <span className="nier-line bottom" />
        <span className="nier-line left" />
        <span className="intro-word">
          {WORD.slice(0, typed)}
          <span className="intro-caret" />
        </span>
      </div>
    </div>
  );
}
