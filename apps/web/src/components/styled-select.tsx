"use client";

import { createPortal } from "react-dom";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

type SelectOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

type MenuPosition = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
};

export function StyledSelect({
  name,
  id,
  options,
  defaultValue,
  value,
  onValueChange,
  required,
  disabled = false,
  className = "",
  placeholder = "Choose an option",
}: {
  name?: string;
  id?: string;
  options: SelectOption[];
  defaultValue?: string | null;
  value?: string;
  onValueChange?: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
}) {
  const generatedId = useId();
  const controlId = id ?? name ?? `select-${generatedId}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const typeaheadRef = useRef("");
  const typeaheadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue ?? "");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [invalid, setInvalid] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const selectedValue = value ?? uncontrolledValue;
  const selectedIndex = options.findIndex((option) => option.value === selectedValue);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const enabledIndices = options.flatMap((option, index) => option.disabled ? [] : [index]);

  useEffect(() => () => {
    if (typeaheadTimerRef.current) clearTimeout(typeaheadTimerRef.current);
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    function updatePosition() {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;

      const margin = 12;
      const gap = 8;
      const below = window.innerHeight - rect.bottom - margin;
      const above = rect.top - margin;
      const placeAbove = below < 220 && above > below;
      const maxHeight = Math.max(96, Math.min(280, placeAbove ? above - gap : below - gap));

      setPosition({
        top: placeAbove ? Math.max(margin, rect.top - maxHeight - gap) : rect.bottom + gap,
        left: Math.max(margin, Math.min(rect.left, window.innerWidth - rect.width - margin)),
        width: rect.width,
        maxHeight,
      });
    }

    const positionFrame = requestAnimationFrame(updatePosition);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);

    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (
        target instanceof Node &&
        !rootRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      cancelAnimationFrame(positionFrame);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [open]);

  function openAt(index = selectedIndex) {
    const firstEnabled = enabledIndices[0] ?? -1;
    setActiveIndex(index >= 0 && enabledIndices.includes(index) ? index : firstEnabled);
    setOpen(true);
  }

  function moveActive(direction: -1 | 1) {
    if (enabledIndices.length === 0) {
      openAt(-1);
      return;
    }

    const currentIndex = open ? activeIndex : selectedIndex;
    const currentPosition = enabledIndices.indexOf(currentIndex);
    const nextPosition = currentPosition < 0
      ? direction > 0 ? 0 : enabledIndices.length - 1
      : (currentPosition + direction + enabledIndices.length) % enabledIndices.length;
    openAt(enabledIndices[nextPosition]);
  }

  function chooseOption(index: number) {
    const option = options[index];
    if (!option || option.disabled) return;

    if (value === undefined) setUncontrolledValue(option.value);
    onValueChange?.(option.value);
    setInvalid(false);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(event.key === "ArrowDown" ? 1 : -1);
      return;
    }

    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const index = event.key === "Home" ? enabledIndices[0] : enabledIndices.at(-1);
      if (index !== undefined) openAt(index);
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (open && activeIndex >= 0) chooseOption(activeIndex);
      else openAt();
      return;
    }

    if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
      return;
    }

    if (event.key === "Tab") {
      setOpen(false);
      return;
    }

    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      typeaheadRef.current += event.key.toLocaleLowerCase();
      if (typeaheadTimerRef.current) clearTimeout(typeaheadTimerRef.current);
      typeaheadTimerRef.current = setTimeout(() => {
        typeaheadRef.current = "";
      }, 500);

      const search = typeaheadRef.current;
      const start = Math.max(0, enabledIndices.indexOf(selectedIndex) + 1);
      const orderedIndices = [...enabledIndices.slice(start), ...enabledIndices.slice(0, start)];
      const match = orderedIndices.find((index) =>
        options[index].label.toLocaleLowerCase().startsWith(search),
      );
      if (match !== undefined) openAt(match);
    }
  }

  return (
    <div ref={rootRef} className="relative w-full">
      {name && (
        <select
          name={name}
          value={selectedValue}
          required={required}
          disabled={disabled}
          aria-hidden="true"
          tabIndex={-1}
          onInvalid={(event) => {
            event.preventDefault();
            setInvalid(true);
            openAt();
            requestAnimationFrame(() => triggerRef.current?.focus());
          }}
          onChange={() => undefined}
          className="pointer-events-none absolute h-px w-px overflow-hidden opacity-0"
        >
          {!options.some((option) => option.value === "") && <option value="" />}
          {options.map((option, index) => (
            <option key={`${option.value}-${index}`} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>
      )}

      <button
        ref={triggerRef}
        id={controlId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={`${controlId}-listbox`}
        aria-activedescendant={open && activeIndex >= 0 ? `${controlId}-option-${activeIndex}` : undefined}
        aria-required={required || undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${controlId}-error` : undefined}
        disabled={disabled}
        onClick={() => open ? setOpen(false) : openAt()}
        onKeyDown={handleKeyDown}
        className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border bg-gradient-to-b from-white/[0.045] to-white/[0.02] px-3.5 py-2.5 text-left text-sm text-slate-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.035)] outline-none transition duration-200 hover:border-white/20 hover:from-white/[0.065] focus-visible:border-brand-300/60 focus-visible:ring-4 focus-visible:ring-brand-500/15 disabled:cursor-not-allowed disabled:opacity-50 ${
          invalid ? "border-rose-400/60" : open ? "border-brand-300/50" : "border-white/[0.1]"
        } ${className}`}
      >
        <span className={`min-w-0 flex-1 truncate ${selectedOption ? "" : "text-slate-500"}`}>
          {selectedOption?.label ?? placeholder}
        </span>
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 ${
            open ? "rotate-180 text-brand-200" : ""
          }`}
          aria-hidden="true"
        >
          <path d="m5 7.5 5 5 5-5" />
        </svg>
      </button>

      {invalid && (
        <p id={`${controlId}-error`} className="mt-1.5 text-xs text-rose-300">
          Choose an option to continue.
        </p>
      )}

      {open && position && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          id={`${controlId}-listbox`}
          role="listbox"
          aria-labelledby={controlId}
          className="overflow-y-auto rounded-xl border border-white/[0.12] bg-[#090b17]/95 p-1.5 shadow-[0_24px_70px_-20px_rgba(0,0,0,0.9),0_0_30px_-18px_rgba(129,140,248,0.5)] ring-1 ring-white/[0.04] backdrop-blur-2xl"
          style={{
            position: "fixed",
            top: position.top,
            left: position.left,
            width: position.width,
            maxHeight: position.maxHeight,
            zIndex: 1000,
          }}
        >
          {options.length === 0 ? (
            <p className="px-3 py-2.5 text-sm text-slate-500">No options available.</p>
          ) : options.map((option, index) => {
            const selected = index === selectedIndex;
            const active = index === activeIndex;
            return (
              <button
                key={`${option.value}-${index}`}
                id={`${controlId}-option-${index}`}
                type="button"
                role="option"
                aria-selected={selected}
                aria-disabled={option.disabled || undefined}
                tabIndex={-1}
                disabled={option.disabled}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => chooseOption(index)}
                className={`flex min-h-10 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  selected
                    ? "bg-gradient-to-r from-brand-400/[0.18] to-cyan-400/[0.08] text-brand-100"
                    : active
                      ? "bg-white/[0.075] text-white"
                      : "text-slate-300 hover:bg-white/[0.05] hover:text-white"
                }`}
              >
                <span className="min-w-0 truncate">{option.label}</span>
                {selected && (
                  <svg
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-4 w-4 shrink-0 text-cyan-200"
                    aria-hidden="true"
                  >
                    <path d="m4 10 4 4 8-8" />
                  </svg>
                )}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}
