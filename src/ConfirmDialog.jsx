import React, { useEffect, useRef } from 'react';
// Accessible modal confirmation (replaces window.confirm). role=alertdialog, aria-modal, focus moved in and trapped,
// Escape cancels, focus returns to the opener, 44px touch targets. Cancel is the default focus for destructive actions.
export default function ConfirmDialog({ open, title, body, confirmLabel = 'Confirm', cancelLabel = 'Keep going', danger = false, onConfirm, onCancel }) {
  const ref = useRef(null); const opener = useRef(null); const cancelBtn = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    opener.current = document.activeElement; cancelBtn.current?.focus();
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); onCancel(); return; }
      if (e.key !== 'Tab' || !ref.current) return;
      const f = [...ref.current.querySelectorAll('button:not([disabled])')]; if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); opener.current?.focus?.(); };
  }, [open, onCancel]);
  if (!open) return null;
  return (
    <div className="dlg-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={ref} className="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-body">
        <h3 id="dlg-title">{title}</h3><p id="dlg-body">{body}</p>
        <div className="dlg-actions"><button ref={cancelBtn} onClick={onCancel}>{cancelLabel}</button><button className={danger ? 'dlg-danger' : ''} onClick={onConfirm}>{confirmLabel}</button></div>
      </div>
    </div>);
}
