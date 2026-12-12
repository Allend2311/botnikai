import { StyledSelect as Select } from "./styled-select";
import { Field } from "./ui";

export function ChannelSelect({
  name,
  label,
  description,
  options,
  defaultValue,
  required,
}: {
  name: string;
  label: string;
  description?: string;
  options: Array<{ value: string; label: string }>;
  defaultValue?: string | null;
  required?: boolean;
}) {
  return (
    <Field label={label} htmlFor={name} description={description}>
      <Select name={name} options={options} defaultValue={defaultValue} required={required} />
    </Field>
  );
}

export function RoleSelect({
  name,
  label,
  description,
  options,
  defaultValue,
  required,
}: {
  name: string;
  label: string;
  description?: string;
  options: Array<{ value: string; label: string }>;
  defaultValue?: string | null;
  required?: boolean;
}) {
  return (
    <Field label={label} htmlFor={name} description={description}>
      <Select name={name} options={options} defaultValue={defaultValue} required={required} />
    </Field>
  );
}

export function CheckboxGrid({
  name,
  options,
  defaultValues = [],
  emptyLabel = "Nothing available.",
}: {
  name: string;
  options: Array<{ value: string; label: string }>;
  defaultValues?: string[];
  emptyLabel?: string;
}) {
  if (options.length === 0) {
    return <p className="text-sm text-slate-500">{emptyLabel}</p>;
  }

  return (
    <div className="grid max-h-64 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
      {options.map((option) => (
        <label
          key={option.value}
          className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-white/[0.06] bg-white/[0.018] px-3 py-2.5 text-sm transition hover:border-brand-400/20 hover:bg-brand-500/[0.035]"
        >
          <input
            type="checkbox"
            name={name}
            value={option.value}
            defaultChecked={defaultValues.includes(option.value)}
            className="h-4 w-4 shrink-0 rounded border-white/20 bg-ink-800 text-brand-600 focus:ring-brand-500/40"
          />
          <span className="truncate text-xs text-slate-300 sm:text-sm">{option.label}</span>
        </label>
      ))}
    </div>
  );
}
