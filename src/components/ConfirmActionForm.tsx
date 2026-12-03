"use client";

import type { FormEvent, ReactNode } from "react";

export interface ConfirmationSummaryField {
  name: string;
  label: string;
  previousValue: string;
}

export function ConfirmActionForm({
  action,
  children,
  className,
  confirmMessage,
  summaryFields = [],
}: {
  action: (formData: FormData) => void | Promise<void>;
  children: ReactNode;
  className?: string;
  confirmMessage: string;
  summaryFields?: ConfirmationSummaryField[];
}) {
  function confirmSubmission(event: FormEvent<HTMLFormElement>) {
    const fields = new FormData(event.currentTarget);
    const summary = summaryFields.map(({ name, label, previousValue }) => {
      const nextValue = fields.get(name);
      const nextText = nextValue == null ? "(not set)" : String(nextValue);
      return `${label}: ${previousValue} → ${nextText}`;
    });

    if (!window.confirm([confirmMessage, ...summary].join("\n"))) {
      event.preventDefault();
    }
  }

  return (
    <form action={action} className={className} onSubmit={confirmSubmission}>
      {children}
    </form>
  );
}
