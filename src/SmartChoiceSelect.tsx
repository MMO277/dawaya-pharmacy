import { useEffect, useMemo, useState } from 'react';

// Same dropdown look as main Dawaya (SmartChoiceSelect): never the native
// Android <select> sheet. Mostafa's rule 2026-12-26 — one dropdown style
// across Dawaya and Dawaya Pharmacies.
export interface SmartChoiceOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export default function SmartChoiceSelect({
  value,
  onChange,
  options,
  placeholder = 'اختر من القائمة',
  modalTitle = 'اختر من القائمة',
  disabled = false,
}: {
  value: string;
  onChange: (newValue: string) => void;
  options: SmartChoiceOption[];
  placeholder?: string;
  modalTitle?: string;
  disabled?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const selected = options.find((o) => String(o.value) === String(value)) || options[0];
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) => o.label.toLowerCase().includes(q) || String(o.value).toLowerCase().includes(q),
    );
  }, [options, searchQuery]);

  useEffect(() => {
    if (!isOpen) {
      setSearchQuery('');
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen]);

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setIsOpen(true)}
        className="dawaya-smart-select-trigger"
        aria-haspopup="dialog"
      >
        <span className="dawaya-smart-select-text">{selected ? selected.label : placeholder}</span>
        <span className="dawaya-smart-select-arrow" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </button>
      {isOpen && (
        <div className="dawaya-smart-select-backdrop" onClick={() => setIsOpen(false)}
          role="dialog" aria-modal="true" aria-label={modalTitle}>
          <div className="dawaya-smart-select-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="dawaya-smart-select-header">
              <h3>{modalTitle}</h3>
              <button type="button" className="dawaya-smart-select-close"
                onClick={() => setIsOpen(false)} aria-label="إغلاق">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2.5" strokeLinecap="round">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
            {options.length > 6 && (
              <input type="search" value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ابحث سريعاً في الاختيارات..." />
            )}
            <div className="dawaya-smart-select-grid">
              {filtered.length === 0 ? (
                <p className="muted">لا توجد نتائج مطابقة لبحثك</p>
              ) : filtered.map((opt) => {
                const isSelected = String(opt.value) === String(value);
                return (
                  <button key={`${opt.value}-${opt.label}`} type="button" disabled={opt.disabled}
                    className={`dawaya-smart-select-option${isSelected ? ' selected' : ''}`}
                    onClick={() => { onChange(opt.value); setIsOpen(false); }}>
                    <span>{opt.label}</span>
                    {opt.description && <small>{opt.description}</small>}
                    {isSelected && (
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
