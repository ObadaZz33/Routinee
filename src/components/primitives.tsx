"use client";

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { X, type LucideIcon } from "lucide-react";
import { useLanguage } from "@/components/language";
import "./mobile-polish.css";

export function Dialog({ title, children, onClose, dismissible = true, footer }: {
  title: string; children: ReactNode; onClose: () => void; dismissible?: boolean; footer?: ReactNode;
}) {
  const { t } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const heading = useId();

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = document.activeElement;
    element.showModal();
    const scrollArea = element.classList.contains("dialog-with-footer") ? inner.current ?? element : element;
    const viewport = window.visualViewport;
    let frame = 0;
    function fitViewport() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        if (!element || !viewport) return;
        element.style.setProperty("--dialog-visible-height", `${viewport.height}px`);
        element.style.setProperty("--dialog-visible-top", `${viewport.offsetTop}px`);
        element.toggleAttribute("data-keyboard-open", window.innerHeight - viewport.height > 120);
        const focused = document.activeElement;
        if (!(focused instanceof HTMLElement) || !scrollArea.contains(focused)) return;
        const bounds = scrollArea.getBoundingClientRect();
        const field = focused.getBoundingClientRect();
        const header = element.querySelector(".dialog-header")?.getBoundingClientRect();
        const top = Math.max(bounds.top + 12, header?.bottom ?? bounds.top + 12);
        const bottom = bounds.bottom - 12;
        if (field.bottom > bottom) scrollArea.scrollTop += field.bottom - bottom;
        else if (field.top < top) scrollArea.scrollTop -= top - field.top;
      });
    }
    viewport?.addEventListener("resize", fitViewport);
    viewport?.addEventListener("scroll", fitViewport);
    window.addEventListener("resize", fitViewport);
    element.addEventListener("focusin", fitViewport);
    fitViewport();
    return () => {
      window.cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", fitViewport);
      viewport?.removeEventListener("scroll", fitViewport);
      window.removeEventListener("resize", fitViewport);
      element.removeEventListener("focusin", fitViewport);
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected && !element.contains(opener)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  async function dismiss() {
    if (!dismissible) return;
    const element = dialog.current;
    if (!element || element.hasAttribute("data-closing")) return;
    element.setAttribute("data-closing", "");
    const animations = element.getAnimations?.() ?? [];
    if (animations.length) {
      await Promise.allSettled(animations.map((animation) => animation.finished));
    }
    if (element.isConnected) onClose();
  }

  return (
    <dialog ref={dialog} className={`dialog${footer ? " dialog-with-footer" : ""}`} aria-labelledby={heading}
      onCancel={(event) => { event.preventDefault(); void dismiss(); }}
      onClick={(event) => { if (event.target === dialog.current) void dismiss(); }}>
      <div className="dialog-inner" ref={inner}>
        <div className="dialog-header">
          <h2 id={heading}>{title}</h2>
          <button type="button" className="icon-button" aria-label={t("Close dialog", "إغلاق النافذة")} disabled={!dismissible} onClick={dismiss}><X /></button>
        </div>
        {children}
      </div>
      {footer && <div className="dialog-footer">{footer}</div>}
    </dialog>
  );
}

export function Empty({ icon: Icon, title, detail, action }: {
  icon: LucideIcon; title: string; detail: string; action?: ReactNode;
}) {
  return <div className="empty">
    <span className="empty-icon"><Icon aria-hidden="true" /></span>
    <h3>{title}</h3>
    <p>{detail}</p>
    {action}
  </div>;
}

export function Progress({ value, label }: { value: number; label: string }) {
  const clamped = Math.max(0, Math.min(100, value));
  return <div className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamped)}>
    <div style={{ transform: `scaleX(${clamped / 100})` }} />
  </div>;
}
