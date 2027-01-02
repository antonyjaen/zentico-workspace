"use client";

import { useEffect } from "react";

const GAP = 8;

/**
 * Keeps every open `.pop` (menus, popovers, pickers) inside the viewport. Menus are anchored to one
 * edge of their trigger with a fixed width, which on phones pushes them off-screen when the trigger
 * sits mid-row. Shifts them with margins (not `translate`, which some menus use for centering)
 * and caps their width/height to the screen. Only touches elements that actually overflow.
 */
function fit(el: HTMLElement) {
  if (el.hidden || !el.isConnected) return;
  const s = el.style;
  s.marginLeft = "";
  s.marginRight = "";
  if (el.dataset.fitW) s.maxWidth = "";
  if (el.dataset.fitH) { s.maxHeight = ""; s.overflowY = ""; }
  delete el.dataset.fitW;
  delete el.dataset.fitH;

  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  if (el.offsetWidth > vw - 2 * GAP) {
    s.maxWidth = `${vw - 2 * GAP}px`;
    el.dataset.fitW = "1";
  }

  // Undo the pop-in scale so we measure the resting box.
  const r = el.getBoundingClientRect();
  if (!r.width) return;
  const scale = r.width / el.offsetWidth;
  const originX = parseFloat(getComputedStyle(el).transformOrigin) || 0;
  const left = r.left - originX * (1 - scale);
  const right = left + el.offsetWidth;
  let dx = 0;
  if (right > vw - GAP) dx = vw - GAP - right;
  if (left + dx < GAP) dx = GAP - left;
  // Left-anchored boxes move with margin-left, right-anchored (right-0) with margin-right.
  if (dx) {
    s.marginLeft = `${Math.round(dx)}px`;
    s.marginRight = `${Math.round(-dx)}px`;
  }

  // Opening downward past the bottom edge: scroll inside instead.
  const top = r.top;
  if (top >= 0 && top + el.offsetHeight > vh - GAP && vh - GAP - top > 120) {
    s.maxHeight = `${Math.floor(vh - GAP - top)}px`;
    s.overflowY = "auto";
    el.dataset.fitH = "1";
  }
}

export function PopoverFit() {
  useEffect(() => {
    let frame = 0;
    const run = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => document.querySelectorAll<HTMLElement>(".pop").forEach(fit));
    };
    const mo = new MutationObserver((records) => {
      for (const m of records) {
        const t = m.target as HTMLElement;
        if (m.type === "attributes" ? t.classList?.contains("pop") : m.addedNodes.length) return run();
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("resize", run);
    run();
    return () => {
      mo.disconnect();
      window.removeEventListener("resize", run);
      cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}
