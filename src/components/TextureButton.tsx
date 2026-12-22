import React, { forwardRef } from 'react';

export type TextureButtonVariant =
  | 'primary'
  | 'accent'
  | 'secondary'
  | 'minimal'
  | 'destructive'
  | 'icon';

export type TextureButtonSize = 'xs' | 'sm' | 'default' | 'lg' | 'icon';

export interface TextureButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: TextureButtonVariant;
  size?: TextureButtonSize;
  fullWidth?: boolean;
}

const OUTER_VARIANTS: Record<TextureButtonVariant, string> = {
  primary:
    'border border-[#1C2430]/25 bg-gradient-to-b from-[#333F52] to-[#1C2430] shadow-[0_1px_2px_rgba(28,36,48,0.14)] hover:from-[#3B485D] hover:to-[#242E3D] active:shadow-none',
  accent:
    'border border-[#1D51B8]/40 bg-gradient-to-b from-[#4B85F5] to-[#2F6FED] shadow-[0_1px_2px_rgba(47,111,237,0.22)] hover:from-[#578EF6] hover:to-[#255CD0] active:shadow-none',
  secondary:
    'border border-[#CBD1DB] bg-gradient-to-b from-[#F5F7FA] to-[#E5E9F0] shadow-[0_1px_2px_rgba(28,36,48,0.05)] hover:from-[#EEF1F6] hover:to-[#DDE2EB] active:shadow-none',
  minimal:
    'border border-[#E3E6EB] bg-gradient-to-b from-[#FFFFFF] to-[#F3F5F8] shadow-[0_1px_2px_rgba(28,36,48,0.04)] hover:border-[#CBD1DB] hover:from-[#FCFDFE] hover:to-[#ECEFF4] active:shadow-none',
  destructive:
    'border border-[#991B1B]/35 bg-gradient-to-b from-[#D44444] to-[#B91C1C] shadow-[0_1px_2px_rgba(185,28,28,0.18)] hover:from-[#DC5252] hover:to-[#9F1818] active:shadow-none',
  icon:
    'border border-[#E3E6EB] bg-gradient-to-b from-[#FFFFFF] to-[#F2F4F7] shadow-[0_1px_2px_rgba(28,36,48,0.04)] hover:border-[#CBD1DB] hover:from-[#FFFFFF] hover:to-[#E9EDF2] active:shadow-none',
};

const INNER_VARIANTS: Record<TextureButtonVariant, string> = {
  primary:
    'bg-gradient-to-b from-[#2A3445] to-[#1C2430] text-white group-hover:from-[#333F52] group-hover:to-[#222B39] group-active:from-[#1C2430] group-active:to-[#1C2430]',
  accent:
    'bg-gradient-to-b from-[#3A78F2] to-[#2F6FED] text-white group-hover:from-[#4781F3] group-hover:to-[#255CD0] group-active:from-[#255CD0] group-active:to-[#255CD0]',
  secondary:
    'bg-gradient-to-b from-[#F4F6F9] to-[#E9EDF3] text-[#1C2430] group-hover:from-[#EEF1F5] group-hover:to-[#E2E6EE] group-active:from-[#E5E9F0] group-active:to-[#E5E9F0]',
  minimal:
    'bg-gradient-to-b from-[#FFFFFF] to-[#F8F9FB] text-[#1C2430] group-hover:from-[#FAFBFD] group-hover:to-[#F0F3F7] group-active:from-[#EFF2F6] group-active:to-[#EFF2F6]',
  destructive:
    'bg-gradient-to-b from-[#CA3535] to-[#B91C1C] text-white group-hover:from-[#D14141] group-hover:to-[#A61919] group-active:from-[#9F1818] group-active:to-[#9F1818]',
  icon:
    'bg-gradient-to-b from-[#FFFFFF] to-[#F7F8FA] text-[#5B6472] group-hover:text-[#1C2430] group-hover:from-[#FFFFFF] group-hover:to-[#EFF2F6] group-active:from-[#EAEEF3] group-active:to-[#EAEEF3]',
};

const OUTER_SIZES: Record<TextureButtonSize, string> = {
  xs: 'rounded-[6px] h-7 min-h-[28px]',
  sm: 'rounded-[7px] h-8 min-h-[32px]',
  default: 'rounded-[8px] h-9 min-h-[36px]',
  lg: 'rounded-[9px] h-10 min-h-[40px]',
  icon: 'rounded-full h-8 w-8 min-h-[32px] min-w-[32px] sm:h-8 sm:w-8',
};

const INNER_SIZES: Record<TextureButtonSize, string> = {
  xs: 'rounded-[5px] px-2 text-[12px] font-medium gap-1',
  sm: 'rounded-[6px] px-3 text-[13px] font-medium gap-1.5',
  default: 'rounded-[7px] px-3.5 text-[13px] font-medium gap-1.5',
  lg: 'rounded-[8px] px-4 text-[14px] font-medium gap-2',
  icon: 'rounded-full p-0',
};

/**
 * Tactile double-bezel button inspired by the Cult UI TextureButton,
 * scaled proportionally to LedgerBoard's 8px grid and Flat 2.0 palette.
 */
export const TextureButton = forwardRef<HTMLButtonElement, TextureButtonProps>(
  (
    {
      variant = 'minimal',
      size = 'default',
      fullWidth = false,
      className = '',
      type = 'button',
      disabled,
      children,
      ...rest
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled}
        className={`group inline-flex items-stretch justify-center p-[1px] shrink-0 whitespace-nowrap select-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed active:translate-y-[0.5px] focus-visible:outline-2 focus-visible:outline-[#2F6FED] focus-visible:outline-offset-2 ${
          fullWidth ? 'w-full' : ''
        } ${OUTER_VARIANTS[variant]} ${OUTER_SIZES[size]} ${className}`}
        {...rest}
      >
        <span
          className={`w-full h-full inline-flex items-center justify-center whitespace-nowrap transition-colors duration-150 ${INNER_VARIANTS[variant]} ${INNER_SIZES[size]}`}
        >
          {children}
        </span>
      </button>
    );
  },
);

TextureButton.displayName = 'TextureButton';
