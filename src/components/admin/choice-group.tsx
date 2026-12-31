'use client';

import { useId } from 'react';
import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint: string;
}

/** One-of-several, where each option needs a line saying what it does. */
export function ChoiceGroup<T extends string>({
  label,
  value,
  choices,
  disabled = false,
  onChange,
}: {
  /** Read out for the group; the visible heading belongs to the caller. */
  label: string;
  value: T;
  choices: Choice<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const id = useId();

  return (
    <RadioGroup
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(next) => onChange(next as T)}
    >
      {choices.map((choice) => (
        <Label
          key={choice.value}
          htmlFor={`${id}-${choice.value}`}
          className={cn(
            'flex items-start gap-3 rounded-md border px-3 py-2.5 transition-colors',
            value === choice.value ? 'border-primary bg-primary/5' : 'border-border',
            disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-secondary/50'
          )}
        >
          <RadioGroupItem
            id={`${id}-${choice.value}`}
            value={choice.value}
            className="mt-0.5 shrink-0"
          />
          <span className="space-y-1">
            <span className="block">{choice.label}</span>
            <span className="block text-xs font-normal leading-relaxed text-muted-foreground">
              {choice.hint}
            </span>
          </span>
        </Label>
      ))}
    </RadioGroup>
  );
}
