import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ui-primary)] disabled:pointer-events-none disabled:opacity-50 cursor-pointer',
  {
    variants: {
      variant: {
        default: 'bg-[var(--ui-primary)] text-[var(--ui-primary-fg)] hover:brightness-110',
        secondary:
          'border border-[var(--ui-border-strong)] bg-[var(--ui-card)] text-[var(--ui-fg)] hover:bg-[var(--ui-hover)]',
        outline:
          'border border-[var(--ui-border)] bg-transparent text-[var(--ui-soft)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)]',
        ghost: 'text-[var(--ui-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-fg)]',
        destructive:
          'border border-[color-mix(in_srgb,var(--ui-bad)_30%,transparent)] text-[var(--ui-bad)] hover:bg-[color-mix(in_srgb,var(--ui-bad)_10%,transparent)]',
        confirm:
          'border border-[color-mix(in_srgb,var(--ui-ok)_35%,transparent)] text-[var(--ui-ok)] hover:bg-[color-mix(in_srgb,var(--ui-ok)_10%,transparent)]',
      },
      size: {
        default: 'h-8 px-3',
        sm: 'h-7 px-2.5 text-xs',
        icon: 'h-7 w-7',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'sm',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  ),
);
Button.displayName = 'Button';
