"use client";

import type { ReactNode } from "react";
import { ArrowLeft, ChevronRight, X } from "lucide-react";

export type MobileScreen =
  | "dashboard" | "more" | "projects" | "connectors" | "connectorBrowse" | "capabilities"
  | "voice" | "app" | "personalize" | "memory" | "privacy" | "sharing"
  | "licenses" | "about" | "automation";

export function ScreenHeader({ title, onBack, action, close = false }: { title: string; onBack: () => void; action?: ReactNode; close?: boolean }) {
  return <header className="native-screen-header"><button className="native-circle-button" onClick={onBack} aria-label={close ? "Close" : "Back"}>{close ? <X size={23} /> : <ArrowLeft size={23} />}</button><h1>{title}</h1><div className="native-header-action">{action}</div></header>;
}

export function NativeCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`native-card ${className}`}>{children}</section>;
}

export function NativeToggle({ checked, onChange, label, disabled = false }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`native-switch ${checked ? "on" : ""}`} onClick={() => onChange(!checked)}><span /></button>;
}

export function NativeRow({ title, description, icon, toggle, onClick, value, danger = false, disabled = false }: {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  toggle?: { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean };
  onClick?: () => void;
  value?: string;
  danger?: boolean;
  disabled?: boolean;
}) {
  const content = <>{icon && <span className="native-row-icon">{icon}</span>}<span className="native-row-copy"><strong>{title}</strong>{description && <span className="native-row-description">{description}</span>}</span>{value && <span className="native-row-value">{value}</span>}{toggle ? <NativeToggle checked={toggle.checked} onChange={toggle.onChange} label={title} disabled={toggle.disabled || disabled} /> : onClick && <ChevronRight className="native-row-chevron" size={20} />}</>;
  if (onClick && !toggle) return <button className={`native-row native-row-button ${danger ? "danger" : ""}`} onClick={onClick} disabled={disabled}>{content}</button>;
  return <div className={`native-row ${danger ? "danger" : ""} ${disabled ? "disabled" : ""}`}>{content}</div>;
}

export function NativeSectionLabel({ children }: { children: ReactNode }) {
  return <h2 className="native-section-label">{children}</h2>;
}

export function NativeSheet({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  return <div className={`native-sheet-layer ${open ? "open" : ""}`} aria-hidden={!open}><button className="native-sheet-scrim" onClick={onClose} aria-label="Close sheet" /><section className="native-sheet" role="dialog" aria-modal="true" aria-label={title}><div className="native-sheet-handle" /><header><h2>{title}</h2><button onClick={onClose} aria-label="Close"><X size={21} /></button></header><div className="native-sheet-body">{children}</div></section></div>;
}

export function NativeEmpty({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return <div className="native-empty"><span>{icon}</span><h3>{title}</h3><p>{description}</p></div>;
}
