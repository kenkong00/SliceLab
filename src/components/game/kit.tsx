// 游戏工坊通用 UI 组件
import React, { useEffect, useMemo, useState } from "react";
import { api, type ImageMeta } from "@/lib/api";

export function Section({
  title, desc, actions, children, className = "",
}: {
  title?: React.ReactNode;
  desc?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel p-4 ${className}`}>
      {(title || actions) && (
        <header className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && <h3 className="text-[13px] font-semibold text-fg">{title}</h3>}
            {desc && <p className="mt-0.5 text-[11px] leading-relaxed text-fg-dim">{desc}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Field({
  label, hint, children, className = "",
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 flex items-center justify-between gap-2 text-[10px] uppercase tracking-[0.12em] text-fg-dim">
        <span className="truncate">{label}</span>
        {hint && <span className="normal-case tracking-normal text-fg-dim/70">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

export function NumberInput({
  value, onChange, step = 1, min, max, suffix, className = "",
}: {
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  className?: string;
}) {
  return (
    <div className={`flex items-center gap-1 ${className}`}>
      <input
        type="number"
        className="input w-full py-1.5 font-mono text-xs"
        value={Number.isFinite(value) ? value : 0}
        step={step}
        min={min}
        max={max}
        onChange={(e) => {
          const v = Number(e.target.value);
          onChange(Number.isFinite(v) ? v : 0);
        }}
      />
      {suffix && <span className="shrink-0 font-mono text-[10px] text-fg-dim">{suffix}</span>}
    </div>
  );
}

export function TextInput({
  value, onChange, placeholder, className = "",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <input
      className={`input w-full py-1.5 text-xs ${className}`}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function Select({
  value, onChange, options, className = "",
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
}) {
  return (
    <select
      className={`input w-full py-1.5 text-xs ${className}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

export function ColorInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="color"
        className="h-7 w-9 cursor-pointer rounded border border-ink-700 bg-transparent p-0.5"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <input
        className="input w-full py-1 font-mono text-[11px]"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={`inline-flex items-center gap-2 text-xs ${checked ? "text-accent" : "text-fg-dim"}`}
    >
      <span className={`relative h-4 w-7 rounded-full transition-colors ${checked ? "bg-accent/80" : "bg-ink-600"}`}>
        <span
          className={`absolute top-0.5 h-3 w-3 rounded-full bg-ink-950 transition-all ${checked ? "left-3.5" : "left-0.5"}`}
        />
      </span>
      {label}
    </button>
  );
}

export function Modal({
  open, title, onClose, children, width = "720px", footer,
}: {
  open: boolean;
  title: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  width?: string;
  footer?: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm" onMouseDown={onClose}>
      <div
        className="panel flex max-h-[86vh] w-full flex-col overflow-hidden shadow-panel"
        style={{ maxWidth: width }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b border-ink-700 px-4 py-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={onClose}>关闭</button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>
        {footer && <footer className="flex items-center justify-end gap-2 border-t border-ink-700 px-4 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

// ---------------- 素材选择 ----------------
export function AssetThumb({ id, size = 40, className = "" }: { id?: number | null; size?: number; className?: string }) {
  if (!id) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center rounded border border-dashed border-ink-600 bg-ink-950 text-[9px] text-fg-dim ${className}`}
        style={{ width: size, height: size }}
      >
        空
      </div>
    );
  }
  return (
    <img
      src={api.getImageThumbnailUrl(id)}
      className={`shrink-0 rounded border border-ink-700 bg-ink-950 object-contain ${className}`}
      style={{ width: size, height: size }}
      alt=""
    />
  );
}

export function AssetPicker({
  open, title = "选择素材", onClose, onPick, allowClear = true,
}: {
  open: boolean;
  title?: string;
  onClose: () => void;
  onPick: (id: number) => void;
  allowClear?: boolean;
}) {
  const [images, setImages] = useState<ImageMeta[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);

  const load = async (offset = 0, append = false) => {
    setLoading(true);
    try {
      const res = await api.listImages({ search: search || undefined, limit: 80, offset });
      setImages((prev) => (append ? [...prev, ...res.items] : res.items));
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSelected(null);
    void load(0, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const grid = useMemo(
    () => (
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
        {images.map((img) => (
          <button
            key={img.id}
            type="button"
            onClick={() => setSelected(img.id)}
            onDoubleClick={() => { onPick(img.id); onClose(); }}
            className={`group relative overflow-hidden rounded-lg border bg-ink-950 p-1 text-left transition ${
              selected === img.id ? "border-accent shadow-glow" : "border-ink-700 hover:border-ink-500"
            }`}
          >
            <div className="checker-bg flex h-20 items-center justify-center rounded">
              <img src={api.getImageThumbnailUrl(img.id)} className="max-h-full max-w-full object-contain" alt="" loading="lazy" />
            </div>
            <div className="mt-1 truncate px-0.5 text-[9px] text-fg-muted" title={img.name}>{img.name}</div>
            <div className="px-0.5 font-mono text-[8px] text-fg-dim">#{img.id} · {img.width}×{img.height}</div>
          </button>
        ))}
        {!loading && images.length === 0 && (
          <div className="col-span-full py-14 text-center text-xs text-fg-dim">
            素材库为空。先在「素材库 / 拆图」里导入图片。
          </div>
        )}
      </div>
    ),
    [images, selected, loading, onPick, onClose]
  );

  return (
    <Modal open={open} title={title} onClose={onClose} width="980px" footer={
      <>
        {allowClear && (
          <button className="btn-ghost text-xs" onClick={() => { onPick(0); onClose(); }}>清空绑定</button>
        )}
        <button className="btn-ghost text-xs" onClick={onClose}>取消</button>
        <button
          className="btn-primary text-xs"
          disabled={!selected}
          onClick={() => { if (selected) { onPick(selected); onClose(); } }}
        >
          使用所选素材
        </button>
      </>
    }>
      <div className="mb-3 flex items-center gap-2">
        <input
          className="input w-full py-1.5 text-xs"
          placeholder="搜索素材名称…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void load(0, false); }}
        />
        <button className="btn-ghost shrink-0 text-xs" onClick={() => void load(0, false)}>{loading ? "加载中" : "搜索"}</button>
      </div>
      {grid}
      {images.length < total && (
        <div className="mt-3 text-center">
          <button className="btn-ghost text-xs" onClick={() => void load(images.length, true)}>加载更多（{images.length}/{total}）</button>
        </div>
      )}
    </Modal>
  );
}

export function AssetField({
  label, value, onChange, hint,
}: {
  label: string;
  value?: number | null;
  onChange: (id: number | null) => void;
  hint?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-[0.12em] text-fg-dim">
        <span>{label}</span>
        {hint && <span className="normal-case tracking-normal text-fg-dim/70">{hint}</span>}
      </div>
      <div className="flex items-center gap-2">
        <AssetThumb id={value} size={34} />
        <button className="btn-ghost flex-1 px-2 py-1 text-[11px]" onClick={() => setOpen(true)}>
          {value ? `素材 #${value}` : "选择素材"}
        </button>
        {value ? (
          <button className="btn-ghost px-2 py-1 text-[11px]" onClick={() => onChange(null)}>清除</button>
        ) : null}
      </div>
      <AssetPicker open={open} onClose={() => setOpen(false)} onPick={(id) => onChange(id || null)} title={label} />
    </div>
  );
}

export function Stat({ label, value, accent }: { label: string; value: React.ReactNode; accent?: boolean }) {
  return (
    <div className="rounded-lg border border-ink-700 bg-ink-950/60 px-3 py-2">
      <div className="text-[9px] uppercase tracking-[0.14em] text-fg-dim">{label}</div>
      <div className={`mt-0.5 font-mono text-sm ${accent ? "text-accent" : "text-fg"}`}>{value}</div>
    </div>
  );
}
