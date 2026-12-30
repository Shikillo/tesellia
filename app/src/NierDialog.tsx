// A dialog in the system-menu style: its frame is drawn first (each side grows out of a corner,
// clockwise), then its contents appear; closing plays it backwards before onClose runs.
import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react';
import gsap from 'gsap';

interface Props {
  className: string;
  onClose(): void;
  /** Gets `close`, which animates the dialog out and then calls onClose. */
  children(close: () => void): ReactNode;
}

export function NierDialog({ className, onClose, children }: Props) {
  const backRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const intro = useRef<gsap.core.Timeline | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    const back = backRef.current;
    if (!box || !back) return;
    const q = (s: string) => box.querySelectorAll(s);
    const t = gsap
      .timeline({ defaults: { ease: 'power2.inOut' } })
      .fromTo(back, { opacity: 0 }, { opacity: 1, duration: 0.18 }, 0)
      .fromTo(q(':scope > .nier-line.top, :scope > .nier-line.bottom'), { scaleX: 0 }, { scaleX: 1, duration: 0.32 }, 0.02)
      .fromTo(q(':scope > .nier-line.left, :scope > .nier-line.right'), { scaleY: 0 }, { scaleY: 1, duration: 0.32 }, 0.02)
      .fromTo(q(':scope > .nier-dialog-fill'), { opacity: 0 }, { opacity: 1, duration: 0.15 }, 0.22)
      .fromTo(q(':scope > .nier-dialog-body'), { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.22, ease: 'power3.out' }, 0.28);
    intro.current = t;
    return () => {
      t.kill();
    };
  }, []);

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    const box = boxRef.current;
    const back = backRef.current;
    if (!box || !back) return onClose();
    intro.current?.kill();
    const q = (s: string) => box.querySelectorAll(s);
    gsap
      .timeline({ defaults: { ease: 'power2.in' }, onComplete: onClose })
      .to(q(':scope > .nier-dialog-body'), { opacity: 0, y: 6, duration: 0.12 }, 0)
      .to(q(':scope > .nier-dialog-fill'), { opacity: 0, duration: 0.12 }, 0.08)
      .to(q(':scope > .nier-line.top, :scope > .nier-line.bottom'), { scaleX: 0, duration: 0.26, ease: 'power2.inOut' }, 0.1)
      .to(q(':scope > .nier-line.left, :scope > .nier-line.right'), { scaleY: 0, duration: 0.26, ease: 'power2.inOut' }, 0.1)
      .to(back, { opacity: 0, duration: 0.14 }, 0.3);
  }, [onClose]);

  return (
    <div className="t-modal-backdrop nier-dialog-backdrop" ref={backRef} onPointerDown={close}>
      <div className={`t-modal nier-dialog ${className}`} ref={boxRef} onPointerDown={(e) => e.stopPropagation()}>
        <div className="nier-dialog-fill" />
        <span className="nier-line top" />
        <span className="nier-line right" />
        <span className="nier-line bottom" />
        <span className="nier-line left" />
        <div className="nier-dialog-body">{children(close)}</div>
      </div>
    </div>
  );
}
