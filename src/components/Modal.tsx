import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

const modalStack: symbol[] = [];

export function Modal({ title, description, children, onClose, wide = false, dismissOnBackdrop = false, busy = false }: {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  dismissOnBackdrop?: boolean;
  busy?: boolean;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const stackKey = useRef(Symbol('modal'));
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  onCloseRef.current = onClose;
  busyRef.current = busy;

  useEffect(() => {
    const key = stackKey.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalStack.push(key);
    const timer = window.setTimeout(() => {
      const target = dialogRef.current?.querySelector<HTMLElement>('.modal-body [autofocus]')
        ?? dialogRef.current?.querySelector<HTMLElement>(
          '.modal-body input:not([disabled]), .modal-body select:not([disabled]), .modal-body textarea:not([disabled]), .modal-body button:not([disabled])',
        )
        ?? dialogRef.current?.querySelector<HTMLElement>('button:not([disabled])');
      target?.focus();
    }, 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (modalStack.at(-1) !== key) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!busyRef.current) onCloseRef.current();
        return;
      }
      if (event.key === 'Tab') {
        const focusable = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ) ?? []).filter((element) => element.getClientRects().length > 0);
        if (focusable.length === 0) {
          event.preventDefault();
          dialogRef.current?.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable.at(-1)!;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKeyDown);
      const index = modalStack.lastIndexOf(key);
      if (index >= 0) modalStack.splice(index, 1);
      previousFocus?.focus();
    };
  }, []);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => { if (dismissOnBackdrop && !busy) onClose(); }}>
      <section
        ref={dialogRef}
        className={`modal-card ${wide ? 'modal-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        data-navigation-blocked={busy ? 'true' : undefined}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close dialog" disabled={busy}><X size={20} /></button>
        </div>
        <div className="modal-body">{children}</div>
      </section>
    </div>
  );
}
