/* shadcn/ui button pattern (https://github.com/shadcn-ui/ui, MIT) — variant
 * engine is `class-variance-authority`, composition via `@radix-ui/react-slot`.
 * Local adaptation: colors reference this app's globals.css tokens
 * (--accent/--line/--text) instead of shadcn theme tokens, so it sits
 * naturally alongside the existing legacy .button styles. */
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-[13px] font-bold ring-offset-transparent transition-all duration-150 hover:-translate-y-px active:translate-y-0 active:scale-[.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:pointer-events-none disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--accent)] text-[#17110e] shadow-[0_12px_40px_rgba(255,120,73,.18)] hover:bg-[#ff8a61]",
        outline:
          "border border-[var(--line-strong)] bg-white/[.03] text-[var(--text)] hover:bg-white/[.07] hover:border-white/25",
        ghost: "text-[var(--text)] hover:bg-white/[.06]",
        destructive: "bg-[#b3372a] text-white hover:bg-[#c44335]",
      },
      size: {
        default: "min-h-12 px-6 py-3",
        sm: "min-h-9 rounded px-3.5 py-2 text-xs",
        lg: "min-h-13 px-7 py-3.5 text-sm",
        icon: "size-10",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  children?: ReactNode;
}

export function Button({ className, variant, size, asChild = false, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export { buttonVariants };
