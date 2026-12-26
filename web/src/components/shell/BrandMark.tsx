import './BrandMark.css';

export interface BrandMarkProps {
  size?: number;
  className?: string;
}

export function BrandMark({ size = 30, className }: BrandMarkProps) {
  const classes = `ao-brand-mark${className ? ` ${className}` : ''}`;

  return (
    <span
      className={classes}
      style={{ width: size, height: size }}
      aria-hidden="true"
      data-testid="brand-mark"
    >
      <svg viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
        <path
          className="ao-brand-mark-orbit"
          d="M19.8 24.9A6.6 6.6 0 0 0 26.4 18.3"
          strokeLinecap="round"
        />
        <circle className="ao-brand-mark-orbit-dot" cx="26.4" cy="18.3" r="1.45" />
        <path
          className="ao-brand-mark-star"
          d="M15 4.4C15.35 10.4 18.9 14.65 25.6 15C18.9 15.35 15.35 19.6 15 25.6C14.65 19.6 11.1 15.35 4.4 15C11.1 14.65 14.65 10.4 15 4.4Z"
        />
      </svg>
    </span>
  );
}
