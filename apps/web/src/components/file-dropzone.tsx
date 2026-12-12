"use client";

import { useRef, useState, type DragEvent } from "react";

export function FileDropzone({
  id,
  name,
  accept,
  disabled = false,
  fileName,
  onFileChange,
}: {
  id: string;
  name?: string;
  accept: string;
  disabled?: boolean;
  fileName?: string;
  onFileChange: (file: File, input: HTMLInputElement) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function selectFile(file: File | undefined, input: HTMLInputElement | null) {
    if (!file || !input || disabled) return;
    onFileChange(file, input);
  }

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;

    const file = event.dataTransfer.files[0];
    const input = inputRef.current;
    if (!file || !input) return;

    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    selectFile(file, input);
  }

  return (
    <label
      htmlFor={id}
      onDragEnter={(event) => {
        event.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={handleDrop}
      className={`group relative flex min-h-36 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed p-5 text-center transition duration-200 focus-within:outline-none focus-within:ring-4 focus-within:ring-brand-400/20 ${
        dragging
          ? "border-cyan-300/80 bg-cyan-300/[0.09] shadow-[0_0_34px_-14px_rgba(103,232,249,0.65)]"
          : "border-white/[0.14] bg-white/[0.025] hover:border-brand-300/40 hover:bg-brand-400/[0.045]"
      } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
    >
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="file"
        accept={accept}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
        onChange={(event) => selectFile(event.currentTarget.files?.[0], event.currentTarget)}
        className="sr-only"
      />
      <span
        className={`mb-3 flex h-11 w-11 items-center justify-center rounded-xl border transition ${
          dragging
            ? "border-cyan-300/30 bg-cyan-300/10 text-cyan-200"
            : "border-white/10 bg-white/[0.04] text-slate-400 group-hover:border-brand-300/20 group-hover:text-brand-200"
        }`}
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-5 w-5"
        >
          <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" />
          <path d="M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
        </svg>
      </span>
      <span className="text-sm font-medium text-slate-100">
        {dragging ? "Drop your file here" : fileName ? "File ready" : "Drag and drop a file"}
      </span>
      <span id={`${id}-hint`} className="mt-1 text-xs text-slate-500">
        {fileName || "or click to browse your device"}
      </span>
      <span className="mt-3 rounded-full border border-white/[0.08] bg-white/[0.035] px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.12em] text-slate-400 transition group-hover:border-brand-300/20 group-hover:text-brand-200">
        Browse files
      </span>
    </label>
  );
}
