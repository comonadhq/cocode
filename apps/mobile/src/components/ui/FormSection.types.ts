import type { ReactNode } from "react";

import type { AppTextInputProps } from "./AppText";

export interface FormSectionProps {
  readonly title: string;
  readonly children: ReactNode;
}

export interface FormFieldProps extends Omit<AppTextInputProps, "className"> {
  readonly label?: string;
  readonly accessibilityLabel: string;
}
