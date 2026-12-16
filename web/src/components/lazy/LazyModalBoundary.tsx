import { Suspense, type ReactNode } from 'react';

export interface LazyModalBoundaryProps {
  open: boolean;
  children: ReactNode;
}

export function LazyModalBoundary({ open, children }: LazyModalBoundaryProps) {
  if (!open) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}
