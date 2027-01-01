import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Merge Tailwind class names, resolving utility conflicts (shadcn-style cn helper, required by vendored Magic UI components). */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
